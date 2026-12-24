// Loaded only by the isolated Electron smoke server.
const base = process.env.VIBEHARNESS_SMOKE_OAUTH_URL;
if (!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error("Missing local OAuth fixture.");
const originalFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const routes: Record<string, string> = {
    "https://auth.openai.com/api/accounts/oauth/token": "/token",
    "https://auth.openai.com/.well-known/jwks.json": "/jwks",
    "https://auth.openai.com/.well-known/openid-configuration": "/discovery",
    "https://auth.openai.com/oauth/revoke": "/revoke",
    "https://api.openai.com/v1/models": "/models",
    "https://oauth2.googleapis.com/token": "/google/token",
    "https://oauth2.googleapis.com/revoke": "/google/revoke",
    "https://generativelanguage.googleapis.com/v1beta/models": "/google/models",
    "https://console.anthropic.com/v1/oauth/token": "/anthropic/token",
    "https://api.anthropic.com/v1/models": "/anthropic/models",
    "https://api.deepseek.com/anthropic/v1/models": "/deepseek/models",
  };
  const route = routes[`${url.origin}${url.pathname}`];
  return originalFetch(route ? new URL(route, base) : input, init);
}) as typeof fetch;
