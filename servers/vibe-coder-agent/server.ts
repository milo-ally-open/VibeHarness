import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelProviderToken, SessionStoreToken } from "@vibeharness/sdk";
import {
  createAgentHarness,
  createProviderId,
  deleteProviderSettings,
  discoverOpenAICompatibleModels,
  listPersistentSessions,
  SessionDirectoryToken,
  parseConfiguredProvider,
  readProviderSettings,
  saveProviderSettings,
} from "@vibeharness/vibe-coder-agent";
import { ApprovalBroker, type ApprovalRequestEvent } from "./ApprovalBroker.js";
import { getGitDiff, getGitStatus } from "./Git.js";
import { z } from "zod";

const MAX_BODY_BYTES = 1_048_576;

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.byteLength;
    if (length > MAX_BODY_BYTES) throw new RangeError("Request body exceeds the 1 MiB limit.");
    chunks.push(buffer);
  }
  if (length === 0) return {};
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

function sse(response: ServerResponse, event: string, value: unknown): void {
  const json = JSON.stringify(value, (_key, item: unknown) =>
    item instanceof Error ? { name: item.name, message: item.message } : item,
  );
  response.write(`event: ${event}\ndata: ${json}\n\n`);
}

function isError(error: unknown): error is Error {
  return error instanceof Error;
}

export interface RunningServer {
  readonly port: number;
  close(): Promise<void>;
}

export async function startServer(options: { readonly port?: number; readonly host?: string } = {}): Promise<RunningServer> {
  const approvals = new ApprovalBroker();
  const harness = await createAgentHarness({
    watch: process.env.VIBEHARNESS_WATCH === "1",
    approveTool: (request) => approvals.request(request),
    linkSubagentSession: (child, parent) => approvals.linkSession(child, parent),
  });
  const runtime = harness.runtime;
  const guiDirectory = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../build/gui");

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    try {
      if (request.method === "GET" && url.pathname === "/healthz") {
        sendJson(response, 200, { ok: true });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/workspace") {
        sendJson(response, 200, {
          path: process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/git/status") {
        const workspace = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd();
        sendJson(response, 200, await getGitStatus(workspace));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/git/diff") {
        const workspace = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd();
        const filePath = url.searchParams.get("path") ?? "";
        const staged = url.searchParams.get("staged") === "true";
        sendJson(response, 200, { diff: await getGitDiff(workspace, filePath, staged) });
        return;
      }
      if (request.method === "GET" && url.pathname === "/") {
        const gui = await readFile(resolve(guiDirectory, "index.html"), "utf8");
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(gui);
        return;
      }
      if (request.method === "GET" && (url.pathname.startsWith("/assets/") || url.pathname === "/favicon.svg")) {
        const assetPath = resolve(guiDirectory, `.${decodeURIComponent(url.pathname)}`);
        if (!assetPath.startsWith(`${guiDirectory}${sep}`)) {
          sendJson(response, 400, { error: "Invalid asset path." });
          return;
        }
        const body = await readFile(assetPath);
        const contentType = ({
          ".js": "text/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
        } as Record<string, string>)[extname(assetPath)] ?? "application/octet-stream";
        response.writeHead(200, { "content-type": contentType, "cache-control": "public, max-age=31536000, immutable" });
        response.end(body);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/models") {
        const models = await runtime.get(ModelProviderToken).listModels();
        sendJson(response, 200, { models });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/providers") {
        const providers = await readProviderSettings();
        sendJson(response, 200, {
          providers: providers.map(({ apiKey, ...provider }) => ({
            ...provider,
            hasApiKey: Boolean(apiKey),
          })),
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/providers/discover") {
        const body = await readJson(request);
        if (
          typeof body.baseUrl !== "string"
          || (body.apiKey !== undefined && typeof body.apiKey !== "string")
        ) {
          sendJson(response, 400, { error: "baseUrl and an optional apiKey are required." });
          return;
        }
        const models = await discoverOpenAICompatibleModels(
          body.baseUrl,
          typeof body.apiKey === "string" ? body.apiKey : undefined,
        );
        sendJson(response, 200, { models });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/providers") {
        const body = await readJson(request);
        const candidate = parseConfiguredProvider({
          ...body,
          id: typeof body.id === "string" ? body.id : createProviderId(),
        });
        const profile = await saveProviderSettings(candidate);
        const { apiKey, ...safeProfile } = profile;
        sendJson(response, 200, { provider: { ...safeProfile, hasApiKey: Boolean(apiKey) } });
        return;
      }
      const customProviderMatch = /^\/api\/providers\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && customProviderMatch) {
        const deleted = await deleteProviderSettings(decodeURIComponent(customProviderMatch[1]!));
        sendJson(response, deleted ? 200 : 404, { deleted });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/sessions") {
        const sessions = (await listPersistentSessions(runtime.get(SessionDirectoryToken)))
          .filter((session) => !session.id.startsWith("subagent-"));
        sendJson(response, 200, { sessions });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/sessions") {
        const sessionId = randomUUID();
        const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
        sendJson(response, 201, { session });
        return;
      }
      const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const session = await runtime.get(SessionStoreToken).get(sessionId);
        if (!session) {
          sendJson(response, 404, { error: "Session not found." });
          return;
        }
        sendJson(response, 200, { session });
        return;
      }
      const runMatch = /^\/api\/sessions\/([^/]+)\/run$/.exec(url.pathname);
      if (request.method === "POST" && runMatch) {
        const sessionId = decodeURIComponent(runMatch[1]!);
        const body = await readJson(request);
        if (typeof body.message !== "string" || !body.message.trim()) {
          sendJson(response, 400, { error: "A non-empty message is required." });
          return;
        }
        const controller = new AbortController();
        response.once("close", () => {
          if (!response.writableEnded) controller.abort(new DOMException("Client disconnected.", "AbortError"));
        });
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.flushHeaders();
        const runId = randomUUID();
        const unsubscribe = approvals.subscribe((approval: ApprovalRequestEvent) => {
          if (approval.sessionId === sessionId && !response.writableEnded) sse(response, "approval", approval);
        });
        try {
          for await (const event of runtime.run({
            sessionId,
            runId,
            message: body.message,
            ...(typeof body.model === "string" ? { model: body.model } : {}),
            signal: controller.signal,
            budget: { maxTokens: 100_000, maxToolCalls: 100, deadlineMs: 30 * 60_000 },
          })) {
            if (response.writableEnded) break;
            sse(response, "agent", event);
          }
        } finally {
          unsubscribe();
          if (!response.writableEnded) response.end();
        }
        return;
      }
      const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(url.pathname);
      if (request.method === "POST" && approvalMatch) {
        const body = await readJson(request);
        if (typeof body.approved !== "boolean") {
          sendJson(response, 400, { error: "approved must be a boolean." });
          return;
        }
        const resolved = approvals.resolve(decodeURIComponent(approvalMatch[1]!), body.approved);
        sendJson(response, resolved ? 200 : 404, { resolved });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/openai/profile") {
        const profile = await harness.openAI.getProfile();
        sendJson(response, 200, { profile });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/openai/sign-in") {
        const profile = await harness.openAI.signIn();
        sendJson(response, 200, { profile });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/openai/sign-out") {
        await harness.openAI.signOut();
        sendJson(response, 200, { signedOut: true });
        return;
      }
      sendJson(response, 404, { error: "Route not found." });
    } catch (error) {
      if (response.headersSent) {
        if (!response.writableEnded) {
          sse(response, "server_error", { error: isError(error) ? error.message : String(error) });
          response.end();
        }
      } else {
        sendJson(response, error instanceof RangeError ? 413 : error instanceof z.ZodError ? 400 : 500, {
          error: isError(error) ? error.message : String(error),
        });
      }
    }
  });

  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    await harness.dispose();
    throw new Error("The built-in server only binds to loopback. Add an authenticated TLS reverse proxy for remote access.");
  }
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolveListen();
    });
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`VibeHarness server listening at http://${host}:${actualPort}`);

  return {
    port: actualPort,
    close: async () => {
      approvals.close();
      await new Promise<void>((resolveClose, reject) => {
        server.close((error) => error ? reject(error) : resolveClose());
      });
      await harness.dispose();
    },
  };
}

if (import.meta.main) {
  const running = await startServer();
  const stop = (): void => { void running.close().finally(() => process.exit(0)); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
