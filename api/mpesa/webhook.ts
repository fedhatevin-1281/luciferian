import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getSupabaseConfig, supabaseRest } from "../../server/supabase.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

type ApiRequest = IncomingMessage & { body?: unknown };
type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (payload: unknown) => void;
};

type PaymentEvent = {
  event?: unknown;
  timestamp?: unknown;
  data?: {
    checkoutRequestId?: unknown;
    status?: unknown;
    amount?: unknown;
    mpesaReceiptNumber?: unknown;
    [key: string]: unknown;
  };
};

type Deposit = {
  id: string;
  amount_kes: number;
  application_id: string | null;
  status: string;
};

class PayloadTooLargeError extends Error {}

function sendJson(res: ApiResponse, statusCode: number, payload: Record<string, unknown>) {
  if (typeof res.status === "function" && typeof res.json === "function") {
    const target = res.status(statusCode);
    if (typeof target.json === "function") {
      target.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

async function readRawBody(req: ApiRequest): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body, "utf8");
  if (req.body !== undefined) {
    throw new Error("Webhook body parser must be disabled to verify its signature.");
  }

  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 64 * 1024) throw new PayloadTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function headerValue(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function hasValidSignature(rawBody: Buffer, signature: string | null, secret: string): boolean {
  const match = signature?.match(/^sha256=([a-f0-9]{64})$/i);
  if (!match) return false;
  const received = Buffer.from(match[1], "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { ok: false, error: "Method not allowed. Use POST." });
    return;
  }

  const webhookSecret = process.env.MAKAMESCOPAY_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    sendJson(res, 503, { ok: false, error: "MAKAMESCOPAY_WEBHOOK_SECRET is not configured." });
    return;
  }
  const supabase = getSupabaseConfig();
  if (!supabase) {
    sendJson(res, 503, { ok: false, error: "Supabase server credentials are not configured." });
    return;
  }

  let rawBody: Buffer;
  try {
    rawBody = await readRawBody(req);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendJson(res, 413, { ok: false, error: "Webhook payload is too large." });
      return;
    }
    sendJson(res, 500, {
      ok: false,
      error: error instanceof Error ? error.message : "Unable to read webhook request body.",
    });
    return;
  }

  const signature = headerValue(req.headers["x-webhook-signature"]);
  if (!hasValidSignature(rawBody, signature, webhookSecret)) {
    sendJson(res, 401, { ok: false, error: "Invalid webhook signature." });
    return;
  }

  let payload: PaymentEvent;
  try {
    const parsed: unknown = JSON.parse(rawBody.toString("utf8"));
    if (!isRecord(parsed)) throw new Error("Webhook payload must be a JSON object.");
    payload = parsed as PaymentEvent;
  } catch (error) {
    sendJson(res, 400, {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid JSON webhook payload.",
    });
    return;
  }

  const event = payload.event;
  const eventHeader = headerValue(req.headers["x-webhook-event"]);
  if (typeof event !== "string" || eventHeader !== event) {
    sendJson(res, 400, { ok: false, error: "Webhook event header and body do not match." });
    return;
  }
  const timestampHeader = headerValue(req.headers["x-webhook-timestamp"]);
  if (
    typeof payload.timestamp !== "string" ||
    !timestampHeader ||
    timestampHeader !== payload.timestamp
  ) {
    sendJson(res, 400, { ok: false, error: "Webhook timestamp header and body do not match." });
    return;
  }
  if (
    event !== "payment.completed" &&
    event !== "payment.failed" &&
    event !== "payment.cancelled"
  ) {
    sendJson(res, 200, { ok: true, ignored: true });
    return;
  }

  const data = payload.data;
  if (!data) {
    sendJson(res, 400, { ok: false, error: "Webhook is missing payment data." });
    return;
  }
  const checkoutRequestId = data.checkoutRequestId;
  const amount = Number(data.amount);
  if (
    typeof checkoutRequestId !== "string" ||
    !checkoutRequestId.trim() ||
    !Number.isSafeInteger(amount) ||
    amount < 1
  ) {
    sendJson(res, 400, { ok: false, error: "Webhook is missing a valid checkout ID or amount." });
    return;
  }
  if (
    (event === "payment.completed" && data.status !== "completed") ||
    (event === "payment.failed" && data.status !== "failed") ||
    (event === "payment.cancelled" && data.status !== "cancelled")
  ) {
    sendJson(res, 400, { ok: false, error: "Webhook event and payment status do not match." });
    return;
  }

  const query = new URLSearchParams({
    select: "id,amount_kes,application_id,status",
    provider_checkout_id: `eq.${checkoutRequestId}`,
    limit: "1",
  });
  let deposits: Deposit[];
  try {
    deposits = await supabaseRest<Deposit[]>(supabase, `deposits?${query}`, "GET");
  } catch (error) {
    console.error("Could not look up the webhook deposit:", error);
    sendJson(res, 500, { ok: false, error: "Unable to look up this deposit." });
    return;
  }
  const deposit = deposits[0];
  if (!deposit) {
    sendJson(res, 404, { ok: false, error: "No deposit matches this checkout request." });
    return;
  }
  if (deposit.amount_kes !== amount) {
    sendJson(res, 409, { ok: false, error: "Webhook amount does not match the deposit." });
    return;
  }
  if (deposit.status === "succeeded" && event !== "payment.completed") {
    sendJson(res, 200, { ok: true, alreadyProcessed: true });
    return;
  }

  const updateQuery = new URLSearchParams({
    id: `eq.${deposit.id}`,
    status: "neq.succeeded",
  });
  const isCompleted = event === "payment.completed";
  const paymentStatus =
    event === "payment.cancelled" ? "cancelled" : isCompleted ? "succeeded" : "failed";
  const receipt = typeof data.mpesaReceiptNumber === "string" ? data.mpesaReceiptNumber : null;
  const paymentTime =
    typeof payload.timestamp === "string" && Number.isFinite(Date.parse(payload.timestamp))
      ? payload.timestamp
      : new Date().toISOString();
  try {
    await supabaseRest(supabase, `deposits?${updateQuery}`, "PATCH", {
      status: paymentStatus,
      provider_receipt: receipt,
      provider_response: payload as Record<string, unknown>,
      ...(isCompleted ? { paid_at: paymentTime } : {}),
    });

    if (deposit.application_id) {
      const applicationQuery = new URLSearchParams({
        id: `eq.${deposit.application_id}`,
        status: "in.(pending_payment,payment_failed)",
      });
      await supabaseRest(supabase, `membership_applications?${applicationQuery}`, "PATCH", {
        status: isCompleted ? "submitted" : "payment_failed",
      });
    }
  } catch (error) {
    console.error("Could not apply the payment webhook to Supabase:", error);
    sendJson(res, 500, { ok: false, error: "Unable to update this deposit." });
    return;
  }

  sendJson(res, 200, { ok: true });
}
