import type { IncomingMessage, ServerResponse } from "node:http";
import {
  SupabaseAuthConnectionError,
  getAuthenticatedUserId,
  getSupabaseConfig,
  supabaseRest,
  type SupabaseConfig,
} from "../../server/supabase.js";

type ApiRequest = IncomingMessage & { body?: unknown };
type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (payload: unknown) => void;
};

type MembershipApplicationInput = {
  fullName?: unknown;
  email?: unknown;
  username?: unknown;
  country?: unknown;
  introduction?: unknown;
  tier?: unknown;
};

type StkPushBody = {
  phoneNumber?: unknown;
  amount?: unknown;
  accountReference?: unknown;
  transactionDesc?: unknown;
  productType?: unknown;
  productName?: unknown;
  customerEmail?: unknown;
  accessToken?: unknown;
  application?: MembershipApplicationInput;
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

function stringValue(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : null;
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function markDepositFailed(
  config: SupabaseConfig,
  depositId: string,
  applicationId: string | null,
  providerResponse?: Record<string, unknown>,
) {
  await supabaseRest(config, `deposits?id=eq.${depositId}`, "PATCH", {
    status: "failed",
    provider_response: providerResponse ?? null,
  });
  if (applicationId) {
    await supabaseRest(config, `membership_applications?id=eq.${applicationId}`, "PATCH", {
      status: "payment_failed",
    });
  }
}

async function markDepositUnknown(config: SupabaseConfig, depositId: string, error: string) {
  await supabaseRest(config, `deposits?id=eq.${depositId}`, "PATCH", {
    status: "unknown",
    provider_response: { error },
  });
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
  const supabase = getSupabaseConfig();
  if (!supabase) {
    sendJson(res, 500, {
      ok: false,
      error:
        "SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY must be configured to track deposits.",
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
  if (!Number.isFinite(amountKsh) || amountKsh < 1 || amountKsh > 100_000) {
    sendJson(res, 400, { ok: false, error: "Amount in KSH must be between 1 and 100,000." });
    return;
  }

  const productType = body.productType;
  if (productType !== "membership" && productType !== "archive") {
    sendJson(res, 400, { ok: false, error: "Choose a valid product type." });
    return;
  }
  const productName = stringValue(body.productName, 120);
  if (!productName) {
    sendJson(res, 400, { ok: false, error: "A valid product name is required." });
    return;
  }
  if (productType === "membership") {
    const membershipPrices: Record<string, number> = {
      "The Seeker": 1726,
      "The Initiate": 6474,
      "The Inner Circle": 19424,
    };
    const selectedTier = stringValue(body.application?.tier, 80);
    if (
      !selectedTier ||
      productName !== selectedTier ||
      membershipPrices[selectedTier] !== amountKsh
    ) {
      sendJson(res, 400, { ok: false, error: "The membership tier and amount do not match." });
      return;
    }
  }

  const accountReference = stringValue(body.accountReference, 32) || "LUCIFERIAN-ORDER";
  const transactionDesc = stringValue(body.transactionDesc, 64) || "Ordo Lucis Aeternae payment";
  const customerEmail =
    typeof body.customerEmail === "string" && body.customerEmail.trim()
      ? stringValue(body.customerEmail, 254)
      : null;
  if (body.customerEmail && (!customerEmail || !isValidEmail(customerEmail))) {
    sendJson(res, 400, { ok: false, error: "Enter a valid customer email address." });
    return;
  }
  const accessToken =
    typeof body.accessToken === "string" && body.accessToken.trim()
      ? body.accessToken.trim()
      : null;
  const apiUrl = process.env.MAKAMESCOPAY_API_URL?.trim() || DEFAULT_MAKAMESCOPAY_URL;

  let userId: string | null;
  try {
    userId = await getAuthenticatedUserId(supabase, accessToken);
  } catch (error) {
    const connectionError = error instanceof SupabaseAuthConnectionError;
    sendJson(res, connectionError ? 502 : 401, {
      ok: false,
      error: error instanceof Error ? error.message : "Unable to validate sign-in session.",
    });
    return;
  }

  let applicationId: string | null = null;
  if (productType === "membership") {
    const application = body.application;
    const fullName = stringValue(application?.fullName, 120);
    const email = stringValue(application?.email, 254);
    const username = stringValue(application?.username, 40);
    const country = stringValue(application?.country, 80);
    const tier = stringValue(application?.tier, 80);
    const introduction =
      typeof application?.introduction === "string"
        ? application.introduction.trim().slice(0, 2000)
        : "";
    if (!fullName || !email || !username || !country || !tier || !isValidEmail(email)) {
      sendJson(res, 400, {
        ok: false,
        error: "Complete the membership application fields before paying.",
      });
      return;
    }
    try {
      const applications = await supabaseRest<Array<{ id: string }>>(
        supabase,
        "membership_applications",
        "POST",
        {
          user_id: userId,
          full_name: fullName,
          email,
          username,
          country,
          introduction,
          selected_tier: tier,
        },
      );
      applicationId = applications[0]?.id ?? null;
      if (!applicationId) {
        throw new Error("Supabase did not return the new membership application.");
      }
    } catch (error) {
      sendJson(res, 502, {
        ok: false,
        error:
          error instanceof Error
            ? `Unable to save membership application: ${error.message}`
            : "Unable to save membership application.",
      });
      return;
    }
  }

  let deposits: Array<{ id: string }>;
  try {
    deposits = await supabaseRest<Array<{ id: string }>>(supabase, "deposits", "POST", {
      user_id: userId,
      application_id: applicationId,
      product_type: productType,
      product_name: productName,
      amount_kes: amountKsh,
      phone_number: phoneNumber,
      customer_email: customerEmail,
      account_reference: accountReference,
      status: "initiated",
    });
    if (!deposits[0]?.id) {
      throw new Error("Supabase did not return the new deposit record.");
    }
  } catch (error) {
    if (applicationId) {
      try {
        await supabaseRest(supabase, `membership_applications?id=eq.${applicationId}`, "PATCH", {
          status: "payment_failed",
        });
      } catch (updateError) {
        console.error("Could not update membership application after deposit error:", updateError);
      }
    }
    sendJson(res, 502, {
      ok: false,
      error:
        error instanceof Error
          ? `Unable to save deposit record: ${error.message}`
          : "Unable to save deposit record.",
    });
    return;
  }
  const depositId = deposits[0].id;

  let upstream: Response;
  let parsed: Record<string, unknown>;
  try {
    upstream = await fetch(apiUrl, {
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
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      parsed = { raw: rawText };
    }
  } catch (error) {
    try {
      await markDepositUnknown(
        supabase,
        depositId,
        error instanceof Error ? error.message : "The payment provider response was not received.",
      );
    } catch (updateError) {
      console.error("Could not mark M-Pesa request as indeterminate:", updateError);
    }
    sendJson(res, 502, {
      ok: false,
      error:
        error instanceof Error
          ? `Unable to reach MakamescoPay: ${error.message}`
          : "Unable to reach MakamescoPay.",
      depositId,
    });
    return;
  }

  if (!upstream.ok) {
    const errorMsg =
      upstream.status === 401 || upstream.status === 403
        ? `MakamescoPay rejected MAKAMESCOPAY_API_KEY (HTTP ${upstream.status}). Check the key and its live/sandbox environment in Vercel.`
        : (typeof parsed.error === "string" && parsed.error) ||
          (typeof parsed.message === "string" && parsed.message) ||
          `MakamescoPay returned HTTP ${upstream.status}.`;
    try {
      await markDepositFailed(supabase, depositId, applicationId, parsed);
    } catch (updateError) {
      console.error("Could not mark rejected M-Pesa request as failed:", updateError);
    }
    sendJson(res, upstream.status, { ok: false, error: errorMsg, depositId });
    return;
  }

  const nestedData =
    parsed.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>) : {};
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

  let trackingWarning: string | undefined;
  try {
    await supabaseRest(supabase, `deposits?id=eq.${depositId}`, "PATCH", {
      status: "pending",
      provider_checkout_id: checkoutRequestId ?? null,
      provider_response: parsed,
    });
  } catch (error) {
    trackingWarning =
      error instanceof Error ? error.message : "Could not update the deposit tracking record.";
    console.error("M-Pesa request was sent but deposit tracking update failed:", error);
  }

  sendJson(res, 200, {
    ok: true,
    phoneNumber,
    amountKsh,
    accountReference,
    checkoutRequestId,
    depositId,
    message,
    trackingWarning,
  });
}
