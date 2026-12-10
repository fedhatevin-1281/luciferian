import {
  getAuthenticatedUserId,
  getSupabaseConfig,
  SupabaseAuthConnectionError,
  supabaseRest,
} from "../../server/supabase.js";
import {
  getMakamescoPayApiUrl,
  getMakamescoPayStatusUrl,
  normalizePhoneNumber,
  parseProviderResponse,
  providerData,
  readJsonBody,
  sendJson,
  validatePayment,
  type ApiRequest,
  type ApiResponse,
  type ValidatedPayment,
} from "../../server/mpesa.js";

type ApplicationRow = {
  id: string;
  user_id: string | null;
  full_name: string;
  email: string;
  username: string;
  country: string;
  introduction: string;
  selected_tier: string;
};

type DepositRow = {
  id: string;
  user_id: string | null;
  application_id: string | null;
  product_type: string;
  product_name: string;
  amount_kes: number;
  status: string;
  paid_at: string | null;
};

function providerValue(payload: Record<string, unknown>, key: string): unknown {
  if (payload[key] !== undefined) return payload[key];
  return providerData(payload)[key];
}

function queryForCheckoutId(reference: string, select: string): string {
  return new URLSearchParams({
    select,
    provider_checkout_id: `eq.${reference}`,
    limit: "1",
  }).toString();
}

async function findApplication(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  reference: string,
): Promise<ApplicationRow | null> {
  const rows = await supabaseRest<ApplicationRow[]>(
    config,
    `membership_applications?${queryForCheckoutId(
      reference,
      "id,user_id,full_name,email,username,country,introduction,selected_tier",
    )}`,
    "GET",
  );
  return rows[0] ?? null;
}

async function findDeposit(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  reference: string,
): Promise<DepositRow | null> {
  const rows = await supabaseRest<DepositRow[]>(
    config,
    `deposits?${queryForCheckoutId(
      reference,
      "id,user_id,application_id,product_type,product_name,amount_kes,status,paid_at",
    )}`,
    "GET",
  );
  return rows[0] ?? null;
}

function assertSameApplication(
  existing: ApplicationRow,
  payment: ValidatedPayment,
  userId: string | null,
) {
  const application = payment.application;
  if (
    !application ||
    existing.full_name !== application.fullName ||
    existing.email !== application.email ||
    existing.username !== application.username ||
    existing.country !== application.country ||
    existing.selected_tier !== application.tier ||
    (userId !== null && existing.user_id !== null && existing.user_id !== userId)
  ) {
    throw new Error("This payment reference is already linked to a different application.");
  }
}

async function ensureApplication(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  reference: string,
  payment: ValidatedPayment,
  userId: string | null,
): Promise<ApplicationRow | null> {
  if (!payment.application) return null;

  let application = await findApplication(config, reference);
  if (application) {
    assertSameApplication(application, payment, userId);
    return application;
  }

  try {
    const rows = await supabaseRest<ApplicationRow[]>(config, "membership_applications", "POST", {
      user_id: userId,
      full_name: payment.application.fullName,
      email: payment.application.email,
      username: payment.application.username,
      country: payment.application.country,
      introduction: payment.application.introduction,
      selected_tier: payment.application.tier,
      provider_checkout_id: reference,
      status: "submitted",
    });
    application = rows[0] ?? null;
  } catch (error) {
    application = await findApplication(config, reference);
    if (!application) throw error;
  }

  if (!application) {
    throw new Error("Supabase did not return the completed membership application.");
  }
  assertSameApplication(application, payment, userId);
  return application;
}

function assertSameDeposit(existing: DepositRow, payment: ValidatedPayment, userId: string | null) {
  if (
    existing.product_type !== payment.productType ||
    existing.product_name !== payment.productName ||
    existing.amount_kes !== payment.amountKsh ||
    (userId !== null && existing.user_id !== null && existing.user_id !== userId)
  ) {
    throw new Error("This payment reference is already linked to a different purchase.");
  }
}

async function saveCompletedPayment(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  reference: string,
  payment: ValidatedPayment,
  userId: string | null,
  providerResponse: Record<string, unknown>,
  receipt: string | null,
): Promise<{ depositId: string; applicationId: string | null }> {
  const application = await ensureApplication(config, reference, payment, userId);
  const existingDeposit = await findDeposit(config, reference);

  if (existingDeposit) {
    assertSameDeposit(existingDeposit, payment, userId);
    await supabaseRest(config, `deposits?id=eq.${existingDeposit.id}`, "PATCH", {
      status: "succeeded",
      user_id: existingDeposit.user_id ?? userId,
      application_id: application?.id ?? null,
      provider_receipt: receipt,
      provider_response: providerResponse,
      paid_at: existingDeposit.paid_at ?? new Date().toISOString(),
    });
    return { depositId: existingDeposit.id, applicationId: application?.id ?? null };
  }

  let insertedDeposit: Array<{ id: string }> = [];
  try {
    insertedDeposit = await supabaseRest<Array<{ id: string }>>(config, "deposits", "POST", {
      user_id: userId,
      application_id: application?.id ?? null,
      product_type: payment.productType,
      product_name: payment.productName,
      amount_kes: payment.amountKsh,
      phone_number: payment.phoneNumber,
      customer_email: payment.customerEmail,
      account_reference: payment.accountReference,
      provider_checkout_id: reference,
      provider_receipt: receipt,
      provider_response: providerResponse,
      status: "succeeded",
      paid_at: new Date().toISOString(),
    });
  } catch (error) {
    const duplicateDeposit = await findDeposit(config, reference);
    if (!duplicateDeposit) throw error;
    assertSameDeposit(duplicateDeposit, payment, userId);
    return { depositId: duplicateDeposit.id, applicationId: application?.id ?? null };
  }

  if (!insertedDeposit[0]?.id) {
    throw new Error("Supabase did not return the completed deposit record.");
  }
  return { depositId: insertedDeposit[0].id, applicationId: application?.id ?? null };
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    sendJson(res, 405, { ok: false, error: "Method not allowed. Use GET or POST." });
    return;
  }

  const reference = new URL(req.url ?? "/", "http://localhost").searchParams.get("reference");
  if (!reference || reference.length > 200) {
    sendJson(res, 400, { ok: false, error: "A valid payment reference is required." });
    return;
  }

  const apiKey = process.env.MAKAMESCOPAY_API_KEY?.trim();
  if (!apiKey) {
    sendJson(res, 500, { ok: false, error: "MAKAMESCOPAY_API_KEY is not configured." });
    return;
  }

  let payment: ValidatedPayment | null = null;
  if (req.method === "POST") {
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
    payment = validation.payment;
  }

  let upstream: Response;
  let providerResponse: Record<string, unknown>;
  try {
    const statusUrl = getMakamescoPayStatusUrl(getMakamescoPayApiUrl(), reference);
    upstream = await fetch(statusUrl, {
      headers: { "X-API-Key": apiKey, "Cache-Control": "no-cache" },
      cache: "no-store",
    });
    providerResponse = parseProviderResponse(await upstream.text());
  } catch (error) {
    console.error("Could not check MakamescoPay payment status:", error);
    sendJson(res, 502, {
      ok: false,
      status: "pending",
      error:
        error instanceof Error
          ? `Unable to check MakamescoPay payment status: ${error.message}`
          : "Unable to check MakamescoPay payment status.",
    });
    return;
  }

  if (!upstream.ok) {
    const message =
      (typeof providerResponse.error === "string" && providerResponse.error) ||
      (typeof providerResponse.message === "string" && providerResponse.message) ||
      `MakamescoPay returned HTTP ${upstream.status} while checking payment status.`;
    sendJson(res, upstream.status, { ok: false, status: "pending", error: message });
    return;
  }

  const statusValue = providerValue(providerResponse, "status");
  const status = typeof statusValue === "string" ? statusValue.toLowerCase() : "";
  if (status === "pending") {
    sendJson(res, 200, {
      ok: true,
      status,
      reference,
      message: "Complete the STK prompt and keep this page open; records save after confirmation.",
    });
    return;
  }
  if (status === "failed" || status === "cancelled") {
    sendJson(res, 200, {
      ok: true,
      status,
      reference,
      message: `MakamescoPay reports that this payment was ${status}.`,
    });
    return;
  }
  if (status !== "completed") {
    sendJson(res, 502, {
      ok: false,
      status: "pending",
      error: "MakamescoPay returned an unrecognized payment status.",
    });
    return;
  }

  const providerCheckoutId = providerValue(providerResponse, "checkoutRequestId");
  if (typeof providerCheckoutId === "string" && providerCheckoutId !== reference) {
    sendJson(res, 409, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: false,
      error: "MakamescoPay returned a different checkout reference.",
    });
    return;
  }
  if (req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      status: "completed",
      reference,
      receipt: providerValue(providerResponse, "mpesaReceiptNumber") ?? null,
      message: "Payment is complete. Submit checkout details with POST to save its records.",
    });
    return;
  }
  if (!payment) {
    sendJson(res, 400, {
      ok: false,
      error: "Checkout details are required to save a completed payment.",
    });
    return;
  }

  const providerAmount = Number(providerValue(providerResponse, "amount"));
  if (!Number.isFinite(providerAmount) || providerAmount !== payment.amountKsh) {
    sendJson(res, 409, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: false,
      error: "The completed payment amount does not match this purchase.",
    });
    return;
  }
  const providerPhone = providerValue(providerResponse, "phoneNumber");
  if (
    typeof providerPhone === "string" &&
    normalizePhoneNumber(providerPhone) !== payment.phoneNumber
  ) {
    sendJson(res, 409, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: false,
      error: "The completed payment phone number does not match this purchase.",
    });
    return;
  }
  const providerAccountReference = providerValue(providerResponse, "accountReference");
  if (
    typeof providerAccountReference === "string" &&
    providerAccountReference !== payment.accountReference
  ) {
    sendJson(res, 409, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: false,
      error: "The completed payment reference does not match this purchase.",
    });
    return;
  }

  const supabase = getSupabaseConfig();
  if (!supabase) {
    sendJson(res, 503, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: false,
      error: "Payment completed, but Supabase server credentials are not configured to save it.",
    });
    return;
  }

  let userId: string | null;
  try {
    userId = await getAuthenticatedUserId(supabase, payment.accessToken);
  } catch (error) {
    sendJson(res, error instanceof SupabaseAuthConnectionError ? 502 : 401, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: error instanceof SupabaseAuthConnectionError,
      error:
        error instanceof Error
          ? `Payment completed, but its records could not yet be saved: ${error.message}`
          : "Payment completed, but its records could not yet be saved.",
    });
    return;
  }

  const receiptValue = providerValue(providerResponse, "mpesaReceiptNumber");
  const receipt = typeof receiptValue === "string" ? receiptValue : null;
  try {
    const saved = await saveCompletedPayment(
      supabase,
      reference,
      payment,
      userId,
      providerResponse,
      receipt,
    );
    sendJson(res, 200, {
      ok: true,
      status: "completed",
      saved: true,
      reference,
      depositId: saved.depositId,
      applicationId: saved.applicationId,
      receipt,
      message: "Payment completed and records saved.",
    });
  } catch (error) {
    console.error("Could not save verified MakamescoPay payment records:", error);
    sendJson(res, 503, {
      ok: false,
      status: "completed",
      saved: false,
      retryable: true,
      error:
        error instanceof Error
          ? `Payment completed, but records could not yet be saved: ${error.message}`
          : "Payment completed, but records could not yet be saved.",
    });
  }
}
