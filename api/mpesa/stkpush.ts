import type { ApiRequest, ApiResponse } from "../../server/mpesa.js";
import { sendJson } from "../../server/mpesa.js";

export default function handler(_req: ApiRequest, res: ApiResponse) {
  sendJson(res, 410, {
    ok: false,
    error: "This endpoint is retired. Start payments with POST /api/mpesa/create.",
  });
}
