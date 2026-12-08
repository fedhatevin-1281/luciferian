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

export async function supabaseRest<T>(
  config: SupabaseConfig,
  path: string,
  method: "GET" | "POST" | "PATCH",
  payload?: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(`${config.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: config.secretKey,
      Authorization: `Bearer ${config.secretKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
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
