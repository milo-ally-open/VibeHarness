import { createCipheriv, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function startOAuthSmokeFixture(dataDirectory: string) {
  const key = "7".repeat(64);
  const directory = join(dataDirectory, "VibeHarness");
  await mkdir(directory, { recursive: true });
  const profile = {
    issuer: "https://auth.openai.com", subject: "smoke-account", clientId: "smoke-client",
    accessToken: "expired", refreshToken: "revoked", expiresAt: 0,
    scopes: ["chatgpt.tokens.use.direct"], hostId: "urn:uuid:smoke-host",
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(profile)), cipher.final()]);
  const credentials = join(directory, "openai-subscription.enc");
  await writeFile(credentials, [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join("."));
  await writeFile(`${credentials}.host-id`, profile.hostId);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "smoke-key" };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const seen = { revoked: 0, handoffs: 0, exchanges: 0, models: 0 };
  const providers = { google: { handoffs: 0, models: 0, revoked: 0 }, anthropic: { handoffs: 0, models: 0 }, deepseek: { models: 0 } };
  let nonce = "";
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/handoff" && request.method === "POST") {
        const body = await request.json() as { url: string };
        const auth = new URL(body.url);
        const callback = new URL(auth.searchParams.get("redirect_uri") ?? "");
        const vendor = auth.origin === "https://accounts.google.com" ? "google"
          : auth.origin === "https://claude.ai" ? "anthropic"
          : auth.origin === "https://auth.openai.com" ? "openai" : undefined;
        if (!vendor || callback.hostname !== "127.0.0.1"
          || callback.pathname !== "/auth/callback" || auth.searchParams.get("code_challenge_method") !== "S256") {
          return new Response("Invalid authorization", { status: 400 });
        }
        nonce = auth.searchParams.get("nonce") ?? "";
        callback.search = new URLSearchParams({
          code: vendor === "openai" ? "smoke-code" : `smoke-${vendor}-code`, state: auth.searchParams.get("state") ?? "", client_id: auth.searchParams.get("client_id") ?? "",
        }).toString();
        const result = await fetch(callback);
        if (!result.ok) return new Response("Callback failed", { status: 502 });
        await result.text();
        if (vendor === "openai") seen.handoffs++;
        else providers[vendor].handoffs++;
        return Response.json({ ok: true });
      }
      if (/^\/(google|anthropic)\/token$/.test(url.pathname) && request.method === "POST") {
        const vendor = url.pathname.split("/")[1] as "google" | "anthropic";
        const body = new URLSearchParams(await request.text());
        if (body.get("code") !== `smoke-${vendor}-code` || !body.get("code_verifier")) return new Response(null, { status: 400 });
        return Response.json({ access_token: `smoke-${vendor}-access`, refresh_token: `smoke-${vendor}-refresh`, expires_in: 3600 });
      }
      if (url.pathname === "/google/revoke") { providers.google.revoked++; return new Response(null, { status: 200 }); }
      if (url.pathname === "/google/models") {
        providers.google.models++;
        return Response.json({ models: [{ name: "models/gemini-4-carbon-smoke", displayName: "Gemini Smoke", supportedGenerationMethods: ["generateContent"] }] });
      }
      if (url.pathname === "/anthropic/models" || url.pathname === "/deepseek/models") {
        const vendor = url.pathname === "/anthropic/models" ? "anthropic" : "deepseek";
        providers[vendor].models++;
        return Response.json({ data: [{ id: `${vendor === "anthropic" ? "claude" : "deepseek"}-smoke` }] });
      }
      if (url.pathname === "/token" && request.method === "POST") {
        const body = new URLSearchParams(await request.text());
        if (body.get("grant_type") === "refresh_token") {
          seen.revoked++;
          return Response.json({ error: { code: "invalid_grant" } }, { status: 400 });
        }
        if (body.get("code") !== "smoke-code" || !body.get("code_verifier")) return new Response(null, { status: 400 });
        const clientId = body.get("client_id");
        if (!clientId) return new Response(null, { status: 400 });
        seen.exchanges++;
        const unsigned = `${encode({ alg: "RS256", kid: "smoke-key" })}.${encode({
          iss: profile.issuer, sub: profile.subject, aud: clientId, nonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
        })}`;
        return Response.json({
          access_token: "smoke-access", refresh_token: "smoke-refresh", expires_in: 3600,
          scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
          id_token: `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`,
        });
      }
      if (url.pathname === "/jwks") return Response.json({ keys: [jwk] });
      if (url.pathname === "/discovery") return Response.json({ revocation_endpoint: "https://auth.openai.com/oauth/revoke" });
      if (url.pathname === "/revoke" && request.method === "POST") return new Response(null, { status: 200 });
      if (url.pathname === "/models") {
        if (request.headers.get("authorization") !== "Bearer smoke-access") return new Response(null, { status: 401 });
        seen.models++;
        return Response.json({ models: [{ slug: "gpt-smoke", visibility: "list" }] });
      }
      return new Response(null, { status: 404 });
    },
  });
  return { url: server.url, key, seen, providers, stop: () => server.stop(true) };
}
