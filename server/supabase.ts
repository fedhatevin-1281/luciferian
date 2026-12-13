export function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || process.env.SUPABASE_ANON_KEY?.trim();
  const secretKey =
    process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !publishableKey || !secretKey) {
    return null;
  }
  return { url, publishableKey, secretKey };
}

export type SupabaseConfig = NonNullable<ReturnType<typeof getSupabaseConfig>>;

export class SupabaseAuthConnectionError extends Error {}

function logSupabaseFetchFailure(
  baseUrl: string,
  endpoint: string,
  method: string,
  error: unknown,
) {
  let host = "unparseable Supabase URL";
  try {
    host = new URL(baseUrl).host;
  } catch {
    host = "unparseable Supabase URL";
  }

  const details: Record<string, string> = {
    host,
    endpoint,
    method,
    errorName: error instanceof Error ? error.name : "UnknownError",
    errorMessage: error instanceof Error ? error.message : String(error),
  };
  const cause = error instanceof Error ? Reflect.get(error, "cause") : undefined;
  if (cause instanceof Error) {
    details.causeName = cause.name;
    details.causeMessage = cause.message;
  }
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
  ) {
    details.causeCode = cause.code;
  }

  console.error("Supabase request failed before receiving a response.", details);
}

export async function supabaseRest<T>(
  config: SupabaseConfig,
  path: string,
  method: "GET" | "POST" | "PATCH",
  payload?: Record<string, unknown>,
): Promise<T> {
  let response: Response;
  try {
    const headers: Record<string, string> = {
      apikey: config.secretKey,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    };
    if (!config.secretKey.startsWith("sb_secret_")) {
      headers.Authorization = `Bearer ${config.secretKey}`;
    }

    response = await fetch(`${config.url}/rest/v1/${path}`, {
      method,
      headers,
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  } catch (error) {
    logSupabaseFetchFailure(config.url, "/rest/v1", method, error);
    throw error;
  }
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase database request failed (HTTP ${response.status}): ${text}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

export async function getAuthenticatedUserId(
  config: SupabaseConfig,
  accessToken: string | null,
): Promise<string | null> {
  if (!accessToken) return null;
  let response: Response;
  try {
    response = await fetch(`${config.url}/auth/v1/user`, {
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
  } catch (error) {
    logSupabaseFetchFailure(config.url, "/auth/v1/user", "GET", error);
    throw new SupabaseAuthConnectionError(
      error instanceof Error
        ? `Unable to reach Supabase Auth: ${error.message}`
        : "Unable to reach Supabase Auth.",
    );
  }
  if (!response.ok) {
    throw new Error("The current sign-in session is invalid or expired.");
  }
  const user = (await response.json()) as { id?: unknown };
  if (typeof user.id !== "string") {
    throw new Error("Supabase returned an invalid user session.");
  }
  return user.id;
}
