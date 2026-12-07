import type { IncomingMessage, ServerResponse } from "node:http";

type ApiRequest = IncomingMessage & { body?: unknown };
type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (payload: unknown) => void;
};

type StkPushBody = {
  phoneNumber?: unknown;
  amount?: unknown;
  accountReference?: unknown;
  transactionDesc?: unknown;
};

const DEFAULT_MAKAMESCOPAY_URL = "https://mpesa.makamescopay.com/api/payments/stkpush";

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

async function readBody(req: ApiRequest): Promise<StkPushBody> {
  if (req.body && typeof req.body === "object") {
    return req.body as StkPushBody;
  }
  if (typeof req.body === "string") {
    return JSON.parse(req.body) as StkPushBody;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as StkPushBody) : {};
}

function normalizePhoneNumber(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[\s\-()+]/g, "");
  if (/^254(7|1)\d{8}$/.test(digits)) return digits;
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { ok: false, error: "Method not allowed. Use POST." });
    return;
  }

  const apiKey = process.env.MAKAMESCOPAY_API_KEY?.trim();
  if (!apiKey) {
    sendJson(res, 500, {
      ok: false,
      error: "MAKAMESCOPAY_API_KEY is not configured in environment variables.",
    });
    return;
  }

  let body: StkPushBody;
  try {
    body = await readBody(req);
  } catch {
    sendJson(res, 400, { ok: false, error: "Invalid JSON request body." });
    return;
  }

  const phoneNumber = normalizePhoneNumber(body.phoneNumber);
  if (!phoneNumber) {
    sendJson(res, 400, {
      ok: false,
      error: "Enter a valid Kenyan M-Pesa phone number (e.g. 0712345678 or 254712345678).",
    });
    return;
  }

  const amountKsh = Math.round(Number(body.amount));
  if (!Number.isFinite(amountKsh) || amountKsh < 1) {
    sendJson(res, 400, { ok: false, error: "Amount in KSH must be at least 1." });
    return;
  }

  const accountReference =
    typeof body.accountReference === "string" && body.accountReference.trim()
      ? body.accountReference.trim().slice(0, 32)
      : "LUCIFERIAN-ORDER";
  const transactionDesc =
    typeof body.transactionDesc === "string" && body.transactionDesc.trim()
      ? body.transactionDesc.trim().slice(0, 64)
      : "Ordo Lucis Aeternae payment";

  const apiUrl = process.env.MAKAMESCOPAY_API_URL?.trim() || DEFAULT_MAKAMESCOPAY_URL;

  try {
    const upstream = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        phoneNumber,
        amount: amountKsh,
        accountReference,
        transactionDesc,
      }),
    });

    const rawText = await upstream.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      parsed = { raw: rawText };
    }

    if (!upstream.ok) {
      const errorMsg =
        (typeof parsed.error === "string" && parsed.error) ||
        (typeof parsed.message === "string" && parsed.message) ||
        `MakamescoPay returned HTTP ${upstream.status}.`;
      sendJson(res, upstream.status, { ok: false, error: errorMsg, data: parsed });
      return;
    }

    const nestedData =
      parsed.data && typeof parsed.data === "object"
        ? (parsed.data as Record<string, unknown>)
        : {};
    const checkoutRequestId =
      (typeof parsed.CheckoutRequestID === "string" && parsed.CheckoutRequestID) ||
      (typeof parsed.checkoutRequestId === "string" && parsed.checkoutRequestId) ||
      (typeof parsed.checkout_request_id === "string" && parsed.checkout_request_id) ||
      (typeof nestedData.CheckoutRequestID === "string" && nestedData.CheckoutRequestID) ||
      (typeof nestedData.checkoutRequestId === "string" && nestedData.checkoutRequestId) ||
      (typeof nestedData.checkout_request_id === "string" && nestedData.checkout_request_id) ||
      undefined;

    const message =
      (typeof parsed.CustomerMessage === "string" && parsed.CustomerMessage) ||
      (typeof parsed.message === "string" && parsed.message) ||
      (typeof nestedData.CustomerMessage === "string" && nestedData.CustomerMessage) ||
      "M-Pesa STK Push sent. Check your phone and enter your M-Pesa PIN.";

    sendJson(res, 200, {
      ok: true,
      phoneNumber,
      amountKsh,
      accountReference,
      checkoutRequestId,
      message,
      data: parsed,
    });
  } catch (error) {
    sendJson(res, 502, {
      ok: false,
      error:
        error instanceof Error
          ? `Unable to reach MakamescoPay: ${error.message}`
          : "Unable to reach MakamescoPay.",
    });
  }
}
