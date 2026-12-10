import type { ApiRequest, ApiResponse } from "../../server/mpesa.js";
import { sendJson } from "../../server/mpesa.js";

export default function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    sendJson(res, 405, { ok: false, error: "Method not allowed. Use GET." });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    enabled: Boolean(process.env.MAKAMESCOPAY_API_KEY?.trim()),
    provider: "MakamescoPay",
    currency: "KES",
  });
}
