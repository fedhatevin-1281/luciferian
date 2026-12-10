import type { ApiRequest, ApiResponse } from "../../server/mpesa.js";
import {
  getMakamescoPayApiUrl,
  parseProviderResponse,
  providerData,
  readJsonBody,
  sendJson,
  validatePayment,
} from "../../server/mpesa.js";

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { ok: false, error: "Method not allowed. Use POST." });
    return;
  }

  const apiKey = process.env.MAKAMESCOPAY_API_KEY?.trim();
  if (!apiKey) {
    sendJson(res, 500, { ok: false, error: "MAKAMESCOPAY_API_KEY is not configured." });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    sendJson(res, 400, {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid JSON request body.",
    });
    return;
  }
  const validation = validatePayment(body);
  if (!validation.ok) {
    sendJson(res, 400, { ok: false, error: validation.error });
    return;
  }

  let upstream: Response;
  let parsed: Record<string, unknown>;
  try {
    upstream = await fetch(getMakamescoPayApiUrl(), {
      method: "POST",
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        phoneNumber: validation.payment.phoneNumber,
        amount: validation.payment.amountKsh,
        accountReference: validation.payment.accountReference,
        transactionDesc: validation.payment.transactionDesc,
      }),
    });
    parsed = parseProviderResponse(await upstream.text());
  } catch (error) {
    console.error("Could not reach MakamescoPay to create an STK Push:", error);
    sendJson(res, 502, {
      ok: false,
      error:
        error instanceof Error
          ? `Unable to reach MakamescoPay: ${error.message}`
          : "Unable to reach MakamescoPay.",
    });
    return;
  }

  if (!upstream.ok) {
    const error =
      upstream.status === 401 || upstream.status === 403
        ? `MakamescoPay rejected MAKAMESCOPAY_API_KEY (HTTP ${upstream.status}).`
        : (typeof parsed.error === "string" && parsed.error) ||
          (typeof parsed.message === "string" && parsed.message) ||
          `MakamescoPay returned HTTP ${upstream.status}.`;
    sendJson(res, upstream.status, { ok: false, error });
    return;
  }

  const data = providerData(parsed);
  const checkoutRequestId = firstString(
    parsed.CheckoutRequestID,
    parsed.checkoutRequestId,
    parsed.checkout_request_id,
    data.CheckoutRequestID,
    data.checkoutRequestId,
    data.checkout_request_id,
  );
  if (!checkoutRequestId) {
    console.error("MakamescoPay accepted an STK request without returning a checkout request ID.");
    sendJson(res, 502, {
      ok: false,
      error: "MakamescoPay did not return a payment reference, so its status cannot be checked.",
    });
    return;
  }

  const message =
    firstString(parsed.CustomerMessage, parsed.message, data.CustomerMessage, data.message) ||
    "STK Push sent. Complete the payment prompt on your phone.";

  sendJson(res, 200, {
    ok: true,
    status: "pending",
    reference: checkoutRequestId,
    checkoutRequestId,
    phoneNumber: validation.payment.phoneNumber,
    amountKsh: validation.payment.amountKsh,
    accountReference: validation.payment.accountReference,
    productType: validation.payment.productType,
    productName: validation.payment.productName,
    message,
  });
}
