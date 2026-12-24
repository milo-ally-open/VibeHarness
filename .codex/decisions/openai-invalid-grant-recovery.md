# OpenAI invalid grant recovery

The OpenAI subscription provider owns refresh-token exchange and its encrypted credential profile, so handling a revoked grant belongs in that provider adapter. A fresh authorization-code exchange must supply a fresh refresh token; reusing a saved refresh token can preserve an already revoked grant and report a connected account that cannot load models. When refresh returns `invalid_grant`, clear only OAuth tokens while retaining the saved account binding and unrelated API-key/settings fields. Route refresh requests through the provider's injected fetcher so this lifecycle can be exercised deterministically in tests.

Coverage checks missing replacement refresh tokens, invalid-grant recovery, model lookup failure, and account disconnection. Live OpenAI authorization still requires a desktop smoke test with the user's account.
