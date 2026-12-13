import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpOAuthProvider, browserOpenCommand } from "./oauthProvider.js";

let server: Server;
let origin: string;
const roots: string[] = [];
const tokenGrants: string[] = [];
let cimdOnly = false;

afterEach(() => {
  cimdOnly = false;
});

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        ...(cimdOnly
          ? { client_id_metadata_document_supported: true }
          : { registration_endpoint: `${origin}/register` }),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
      }));
      return;
    }
    if (url.pathname === "/client.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        client_name: "VibeHarness test client",
        redirect_uris: ["http://127.0.0.1:53683/callback"],
      }));
      return;
    }
    if (url.pathname === "/register" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          ...(JSON.parse(body) as Record<string, unknown>),
          client_id: "test-client",
        }));
      });
      return;
    }
    if (url.pathname === "/token" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      request.on("end", () => {
        tokenGrants.push(new URLSearchParams(body).get("grant_type") ?? "");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          access_token: "access-token",
          refresh_token: "refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
        }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  origin = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("authorizes with PKCE, persists tokens per issuer, and clears credentials", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-mcp-oauth-"));
  roots.push(homeDirectory);
  let provider: McpOAuthProvider;
  const opened: string[] = [];
  provider = new McpOAuthProvider({
    serverName: "docs-server",
    serverUrl: `${origin}/mcp`,
    homeDirectory,
    scopes: ["read", "write"],
    probeCimd: true,
    cimdCandidates: [`${origin}/client.json`],
    openBrowser: (value) => {
      opened.push(value);
      const authorizationUrl = new URL(value);
      provider.resolveAuthorizationCode(new URL(
        `${provider.redirectUrl}?code=auth-code&state=${authorizationUrl.searchParams.get("state")}`,
      ));
    },
  });

  await provider.prepare();
  expect(provider.clientMetadataUrl).toBeUndefined();
  await Promise.all([provider.ensureAuthorized(), provider.ensureAuthorized()]);
  expect(opened).toHaveLength(1);
  expect(new URL(opened[0]!).searchParams.get("code_challenge_method")).toBe("S256");
  expect(new URL(opened[0]!).searchParams.get("scope")).toBe("read write");
  expect(tokenGrants).toContain("authorization_code");
  expect((await provider.tokens())?.access_token).toBe("access-token");

  const stateFile = join(homeDirectory, ".vibeharness", "mcp-oauth", "docs-server.json");
  const stored = JSON.parse(await readFile(stateFile, "utf8")) as {
    issuer?: string;
    tokens?: { access_token?: string };
  };
  expect(stored.issuer).toBe(`${origin}/mcp`);
  expect(stored.tokens?.access_token).toBe("access-token");

  const differentIssuer = new McpOAuthProvider({
    serverName: "docs-server",
    serverUrl: `${origin}/other`,
    homeDirectory,
  });
  expect(await differentIssuer.tokens()).toBeUndefined();
  await provider.clearTokens();
  expect(await provider.tokens()).toBeUndefined();
  await provider.close();
});

test("uses a live CIMD document only when the authorization server has no DCR endpoint", async () => {
  cimdOnly = true;
  const homeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-mcp-cimd-"));
  roots.push(homeDirectory);
  const provider = new McpOAuthProvider({
    serverName: "cimd-only",
    serverUrl: `${origin}/mcp`,
    homeDirectory,
    probeCimd: true,
    cimdCandidates: [`${origin}/client.json`],
  });
  await provider.prepare();
  expect(provider.clientMetadataUrl).toBe(`${origin}/client.json`);
  await provider.close();
});

test("rejects an OAuth callback with a mismatched state", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "vibeharness-mcp-oauth-state-"));
  roots.push(homeDirectory);
  const provider = new McpOAuthProvider({
    serverName: "csrf",
    serverUrl: `${origin}/mcp`,
    homeDirectory,
    openBrowser: (value) => {
      const authorizationUrl = new URL(value);
      provider.resolveAuthorizationCode(new URL(
        `${provider.redirectUrl}?code=auth-code&state=wrong-state-${authorizationUrl.searchParams.get("state")}`,
      ));
    },
  });
  await expect(provider.ensureAuthorized()).rejects.toThrow("state mismatch");
  await provider.close();
});

test("uses a shell-free browser command on Windows and macOS", () => {
  const url = "https://example.test/authorize?code=abc&state=def";
  expect(browserOpenCommand("win32", url)).toEqual({
    command: "rundll32",
    args: ["url.dll,FileProtocolHandler", url],
  });
  expect(browserOpenCommand("darwin", url)).toEqual({ command: "open", args: [url] });
});
