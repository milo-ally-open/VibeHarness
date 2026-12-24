# OpenAI reauthorization omits stale ID-token hints

When reauthorizing a saved ChatGPT account, keep its issued client ID and host ID but omit the saved `id_token_hint`. This gives the user the account selector and avoids carrying stale identity state into a recovery login. The callback still has to validate against the saved subject before replacing credentials.

This is a reusable OAuth provider behavior in the existing OpenAI provider module. It does not change the Agent runtime contract.
