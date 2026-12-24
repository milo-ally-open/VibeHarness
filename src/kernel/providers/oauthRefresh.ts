/** Inspect only OAuth error codes; transient failures must not erase credentials. */
export async function isRevokedOAuthGrant(response: Response): Promise<boolean> {
  if (response.status !== 400 && response.status !== 401) return false;
  try {
    const body = await response.clone().json() as { error?: unknown };
    return body.error === "invalid_grant";
  } catch {
    return false;
  }
}

export class OAuthGrantRevokedError extends Error {}

/** Retry an OAuth-authenticated request once after an explicit 401.
 * A 403 can indicate missing project or model permissions and must not revoke a grant.
 */
export async function fetchWithOAuthRecovery(
  fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  input: RequestInfo | URL,
  init: RequestInit,
  refresh: (rejectedToken: string) => Promise<string | undefined>,
): Promise<Response> {
  const headers = new Headers(init.headers);
  const authorization = headers.get("authorization");
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const response = await fetcher(input, init);
  if (response.status !== 401 || !token || init.signal?.aborted) return response;
  const replacement = await refresh(token);
  if (!replacement || replacement === token || init.signal?.aborted) return response;
  await response.body?.cancel().catch(() => undefined);
  headers.set("authorization", `Bearer ${replacement}`);
  return fetcher(input, { ...init, headers });
}
