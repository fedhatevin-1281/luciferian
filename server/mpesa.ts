import type { IncomingMessage, ServerResponse } from "node:http";

export type ApiRequest = IncomingMessage & { body?: unknown };
export type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (payload: unknown) => void;
};

export type MembershipApplicationInput = {
  fullName: string;
  email: string;
  username: string;
  country: string;
  introduction: string;
  tier: string;
};

export type ValidatedPayment = {
  phoneNumber: string;
  amountKsh: number;
  accountReference: string;
  transactionDesc: string;
  productType: "membership" | "archive";
  productName: string;
  customerEmail: string | null;
  accessToken: string | null;
  application: MembershipApplicationInput | null;
};

export const DEFAULT_MAKAMESCOPAY_URL = "https://makamescopay.com/api/payments/stkpush";

export function sendJson(res: ApiResponse, statusCode: number, payload: Record<string, unknown>) {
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

export async function readJsonBody(req: ApiRequest): Promise<Record<string, unknown>> {
  if (Buffer.isBuffer(req.body)) {
    return parseJsonRecord(req.body.toString("utf8"));
  }
  if (typeof req.body === "string") {
    return parseJsonRecord(req.body);
  }
  if (isRecord(req.body)) {
    return req.body;
  }
  if (req.body !== undefined) {
    throw new Error("Request body must be a JSON object.");
  }

  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 64 * 1024) {
      throw new Error("Request body is too large.");
    }
    chunks.push(buffer);
  }
  return parseJsonRecord(Buffer.concat(chunks).toString("utf8"));
}

export function validatePayment(
  input: Record<string, unknown>,
): { ok: true; payment: ValidatedPayment } | { ok: false; error: string } {
  const phoneNumber = normalizePhoneNumber(input.phoneNumber);
  if (!phoneNumber) {
    return {
      ok: false,
      error: "Enter a valid Kenyan M-Pesa phone number (e.g. 0712345678 or 254712345678).",
    };
  }

  const amountKsh = Math.round(Number(input.amountKsh ?? input.amount));
  if (!Number.isFinite(amountKsh) || amountKsh < 1 || amountKsh > 100_000) {
    return { ok: false, error: "Amount in KSH must be between 1 and 100,000." };
  }

  const productType = input.productType;
  if (productType !== "membership" && productType !== "archive") {
    return { ok: false, error: "Choose a valid product type." };
  }
  const productName = stringValue(input.productName, 120);
  if (!productName) {
    return { ok: false, error: "A valid product name is required." };
  }

  let application: MembershipApplicationInput | null = null;
  if (productType === "membership") {
    const rawApplication = isRecord(input.application) ? input.application : {};
    const fullName = stringValue(rawApplication.fullName, 120);
    const email = stringValue(rawApplication.email, 254);
    const username = stringValue(rawApplication.username, 40);
    const country = stringValue(rawApplication.country, 80);
    const tier = stringValue(rawApplication.tier, 80);
    const introduction =
      typeof rawApplication.introduction === "string"
        ? rawApplication.introduction.trim().slice(0, 2000)
        : "";
    const membershipPrices: Record<string, number> = {
      "The Seeker": 1726,
      "The Initiate": 6474,
      "The Inner Circle": 19424,
    };
    if (!fullName || !email || !username || !country || !tier || !isValidEmail(email)) {
      return { ok: false, error: "Complete the membership application fields before paying." };
    }
    if (productName !== tier || membershipPrices[tier] !== amountKsh) {
      return { ok: false, error: "The membership tier and amount do not match." };
    }
    application = { fullName, email, username, country, introduction, tier };
  }

  const customerEmail =
    typeof input.customerEmail === "string" && input.customerEmail.trim()
      ? stringValue(input.customerEmail, 254)
      : null;
  if (input.customerEmail && (!customerEmail || !isValidEmail(customerEmail))) {
    return { ok: false, error: "Enter a valid customer email address." };
  }

  return {
    ok: true,
    payment: {
      phoneNumber,
      amountKsh,
      accountReference: stringValue(input.accountReference, 32) || "LUCIFERIAN-ORDER",
      transactionDesc: stringValue(input.transactionDesc, 64) || "Ordo Lucis Aeternae payment",
      productType,
      productName,
      customerEmail,
      accessToken:
        typeof input.accessToken === "string" && input.accessToken.trim()
          ? input.accessToken.trim()
          : null,
      application,
    },
  };
}

export function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new Error("Request body must be a JSON object.");
  }
  return parsed;
}

export function parseProviderResponse(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return isRecord(parsed) ? parsed : { raw };
  } catch {
    return { raw };
  }
}

export function providerData(payload: Record<string, unknown>): Record<string, unknown> {
  return isRecord(payload.data) ? payload.data : payload;
}

export function normalizePhoneNumber(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[\s\-()+]/g, "");
  if (/^254(7|1)\d{8}$/.test(digits)) return digits;
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

export function getMakamescoPayApiUrl(): string {
  const configuredUrl = process.env.MAKAMESCOPAY_API_URL?.trim();
  if (!configuredUrl) return DEFAULT_MAKAMESCOPAY_URL;

  return configuredUrl.replace(
    /^https:\/\/mpesa\.makamescopay\.com(?=\/|$)/i,
    "https://makamescopay.com",
  );
}

export function getMakamescoPayStatusUrl(apiUrl: string, reference: string): string {
  const url = new URL(apiUrl);
  url.pathname = `/api/payments/status/${encodeURIComponent(reference)}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function stringValue(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : null;
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
