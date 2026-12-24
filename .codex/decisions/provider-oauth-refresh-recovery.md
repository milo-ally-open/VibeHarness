# Provider OAuth refresh recovery

Google and Anthropic adapters share a narrow OAuth error classifier. Only an explicit `invalid_grant` from the token endpoint removes the saved OAuth tokens. Preserve API keys and reasoning settings, and avoid replacing credentials if a newer sign-in has already changed the refresh token. Network errors and ordinary permission failures leave credentials intact.

This reusable provider boundary keeps recovery behavior consistent without changing the agent loop or tool permission policy.

An OAuth API request rejected with 401 refreshes the access token and retries once when a replacement is available. A 403 does not trigger refresh or clear credentials. Refresh results are checked against the current profile before saving so a concurrent sign-in or disconnect is respected.
