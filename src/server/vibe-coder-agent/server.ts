import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelProviderToken, SessionStoreToken } from "@vibeharness/sdk";
import { ReloadManagerToken } from "@vibeharness/system/hmr";
import {
  createAgentHarness,
  createProviderId,
  branchPersistentSession,
  deleteProviderSettings,
  deletePersistentSession,
  listWorkspaceFiles,
  readWorkspaceFile,
  commitGitChanges,
  createGitBranch,
  discardGitPaths,
  getGitDiff,
  getGitStatus,
  listGitBranches,
  listGitCommits,
  pullGitChanges,
  pushGitChanges,
  readAgentArchitecture,
  stageAllGitChanges,
  stageGitPaths,
  switchGitBranch,
  unstageGitPaths,
  discoverOpenAIResponsesModels,
  exportSessionMarkdown,
  listPersistentSessions,
  readPersistentSessionTitle,
  searchPersistentSessions,
  SessionDirectoryToken,
  SteeringQueueToken,
  parseConfiguredProvider,
  readProviderSettings,
  saveProviderSettings,
  writePersistentSessionTitle,
  saveAgentArchitecture,
} from "@vibeharness/vibe-coder-agent";
import { ApprovalBroker, type ApprovalRequestEvent } from "./approvalBroker.js";
import { ActiveRuns } from "./activeRuns.js";
import { z } from "zod";

const require = createRequire(import.meta.url);
const { createScheduler } = require("./automationScheduler.cjs") as {
  createScheduler(options: Record<string, unknown>): AutomationScheduler;
};

const MAX_BODY_BYTES = 1_048_576;

interface AutomationScheduler {
  start(): void;
  stop(): void;
  list(): AutomationRecord[];
  save(input: Record<string, unknown>): AutomationRecord;
  remove(id: string): boolean;
  setEnabled(id: string, enabled: boolean): AutomationRecord;
  runNow(id: string): Promise<boolean>;
  handleTurnComplete(sessionId: string, status: string): void;
}

interface AutomationRecord {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  kind: string;
  enabled: boolean;
  nextRunAt: string | null;
  history: Array<{ at: string; status: string; error?: string }>;
  autonomy: string;
  fireCount: number;
}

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
  const eventClients = new Set<ServerResponse>();
  const activeRuns = new ActiveRuns();
  const mutatingSessions = new Set<string>();
  const broadcast = (event: string, value: unknown): void => {
    for (const client of eventClients) {
      if (!client.writableEnded) sse(client, event, value);
    }
  };
  const harness = await createAgentHarness({
    watch: process.env.VIBEHARNESS_WATCH === "1",
    approveTool: (request) => approvals.request(request),
    linkSubagentSession: (child, parent) => approvals.linkSession(child, parent),
    onSubagentProgress: (event) => broadcast("subagent", event),
  });
  const runtime = harness.runtime;
  const steeringQueue = runtime.get(SteeringQueueToken);
  const guiDirectory = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../build/gui");
  const workspaceRoot = resolve(
    process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
  );
  const configRoot = process.env.VIBEHARNESS_CONFIG_DIR
    ?? process.env.XDG_CONFIG_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".config");
  const workspaceKey = createHash("sha256").update(workspaceRoot).digest("hex");
  let automationScheduler: AutomationScheduler;

  const runAutomation = async (sessionId: string, message: string): Promise<void> => {
    let status = "completed";
    const controller = new AbortController();
    if (mutatingSessions.has(sessionId) || !activeRuns.register(sessionId, controller)) {
      automationScheduler.handleTurnComplete(sessionId, "error");
      return;
    }
    try {
      const stream = runtime.run({
        sessionId,
        runId: randomUUID(),
        message,
        signal: controller.signal,
        budget: { maxTokens: 100_000, maxToolCalls: 100, deadlineMs: 30 * 60_000 },
      });
      for await (const event of stream) broadcast("agent", event);
    } catch {
      status = "error";
    } finally {
      activeRuns.finish(sessionId, controller);
      automationScheduler.handleTurnComplete(sessionId, status);
      broadcast("automation-session-complete", { sessionId, status });
    }
  };

  automationScheduler = createScheduler({
    filePath: () => join(configRoot, "VibeHarness", "automations", `${workspaceKey}.json`),
    openSession: async ({ cwd }: { cwd: string }) => {
      if (resolve(cwd) !== workspaceRoot) {
        throw new Error("Automation workspace must match this Agent server workspace.");
      }
      const sessionId = randomUUID();
      await runtime.get(SessionStoreToken).getOrCreate(sessionId);
      return { sessionId };
    },
    deliver: async ({ sessionId, message }: { sessionId: string; message: string }) => {
      void runAutomation(sessionId, message);
    },
    onEvent: (event: { type?: string; automation?: unknown; error?: string }) => {
      if (event.type === "changed") {
        broadcast("automations", { automations: automationScheduler.list() });
      }
      if (event.type === "fire-failed") {
        broadcast("automation-error", {
          automation: event.automation,
          error: event.error,
        });
      }
    },
  });
  const unsubscribeApprovals = approvals.subscribe((approval) => {
    broadcast("approval", approval);
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    try {
      if (request.method === "GET" && url.pathname === "/api/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.flushHeaders();
        eventClients.add(response);
        request.once("close", () => eventClients.delete(response));
        return;
      }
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
      if (request.method === "GET" && url.pathname === "/api/workspace/files") {
        const directory = url.searchParams.get("path") ?? "";
        sendJson(response, 200, {
          entries: await listWorkspaceFiles(workspaceRoot, directory),
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/workspace/file") {
        const path = url.searchParams.get("path") ?? "";
        sendJson(response, 200, await readWorkspaceFile(workspaceRoot, path));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/git/status") {
        sendJson(response, 200, await getGitStatus(workspaceRoot));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/git/log") {
        const workspace = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd();
        const requestedLimit = Number(url.searchParams.get("limit") ?? 30);
        sendJson(response, 200, { commits: await listGitCommits(workspace, requestedLimit) });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/git/branches") {
        const workspace = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd();
        sendJson(response, 200, { branches: await listGitBranches(workspace) });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/git/diff") {
        const workspace = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd();
        const filePath = url.searchParams.get("path") ?? "";
        const staged = url.searchParams.get("staged") === "true";
        sendJson(response, 200, { diff: await getGitDiff(workspace, filePath, staged) });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/stage") {
        const body = await readJson(request);
        await stageGitPaths(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(), body.paths);
        sendJson(response, 200, { staged: true });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/unstage") {
        const body = await readJson(request);
        await unstageGitPaths(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(), body.paths);
        sendJson(response, 200, { unstaged: true });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/stage-all") {
        await stageAllGitChanges(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd());
        sendJson(response, 200, { staged: true });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/discard") {
        const body = await readJson(request);
        await discardGitPaths(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(), body.paths);
        sendJson(response, 200, { discarded: true });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/pull") {
        const summary = await pullGitChanges(process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd());
        sendJson(response, 200, { summary });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/push") {
        const body = await readJson(request);
        const summary = await pushGitChanges(
          process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
          { force: body.force === true },
        );
        sendJson(response, 200, { summary });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/commit") {
        const body = await readJson(request);
        if (typeof body.message !== "string") {
          sendJson(response, 400, { error: "Commit message is required." });
          return;
        }
        const commit = await commitGitChanges(
          process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
          body.message,
        );
        sendJson(response, 200, { commit });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/git/branch") {
        const body = await readJson(request);
        if (typeof body.name !== "string" || typeof body.action !== "string") {
          sendJson(response, 400, { error: "Branch action and name are required." });
          return;
        }
        const workspace = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd();
        if (body.action === "create") await createGitBranch(workspace, body.name);
        else if (body.action === "switch") await switchGitBranch(workspace, body.name);
        else {
          sendJson(response, 400, { error: "Branch action must be 'create' or 'switch'." });
          return;
        }
        sendJson(response, 200, { switched: true });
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
      if (request.method === "GET" && url.pathname === "/api/plugins") {
        const plugins = runtime.get(ReloadManagerToken).list().map((plugin) => ({
          name: plugin.name,
          version: plugin.version,
          state: plugin.state,
          enabled: plugin.enabled,
          watched: plugin.watched,
        }));
        sendJson(response, 200, { plugins });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/architecture") {
        sendJson(response, 200, { architecture: await readAgentArchitecture(workspaceRoot) });
        return;
      }
      if (request.method === "PUT" && url.pathname === "/api/architecture") {
        const body = await readJson(request);
        const architecture = await saveAgentArchitecture(body, workspaceRoot);
        sendJson(response, 200, { architecture });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/automations") {
        sendJson(response, 200, { automations: automationScheduler.list() });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/automations") {
        const body = await readJson(request);
        const automation = automationScheduler.save({ ...body, cwd: workspaceRoot });
        sendJson(response, 200, { automation });
        return;
      }
      const automationMatch = /^\/api\/automations\/([^/]+)$/.exec(url.pathname);
      const automationActionMatch = /^\/api\/automations\/([^/]+)\/(toggle|run)$/.exec(url.pathname);
      if (request.method === "DELETE" && automationMatch) {
        const deleted = automationScheduler.remove(decodeURIComponent(automationMatch[1]!));
        sendJson(response, deleted ? 200 : 404, { deleted });
        return;
      }
      if (request.method === "POST" && automationActionMatch) {
        const id = decodeURIComponent(automationActionMatch[1]!);
        const action = automationActionMatch[2];
        if (action === "toggle") {
          const body = await readJson(request);
          if (typeof body.enabled !== "boolean") {
            sendJson(response, 400, { error: "enabled must be a boolean." });
            return;
          }
          const automation = automationScheduler.setEnabled(id, body.enabled);
          sendJson(response, 200, { automation });
          return;
        }
        const triggered = await automationScheduler.runNow(id);
        sendJson(response, triggered ? 202 : 409, { triggered });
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
        const models = await discoverOpenAIResponsesModels(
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
        const directory = runtime.get(SessionDirectoryToken);
        const sessionsWithTitles = await Promise.all(sessions.map(async (session) => {
          const title = await readPersistentSessionTitle(directory, session.id);
          const preview = session.messages.find((message) => message.role === "user")?.content;
          return {
            id: session.id,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            title,
            preview: preview?.slice(0, 120) ?? "",
          };
        }));
        sendJson(response, 200, { sessions: sessionsWithTitles });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/sessions/search") {
        const query = url.searchParams.get("q") ?? "";
        if (!query.trim() || query.length > 200) {
          sendJson(response, 400, { error: "Search query must contain 1 to 200 characters." });
          return;
        }
        const requestedLimit = Number(url.searchParams.get("limit") ?? 20);
        const limit = Number.isFinite(requestedLimit)
          ? Math.max(1, Math.min(50, Math.trunc(requestedLimit)))
          : 20;
        const hits = await searchPersistentSessions(
          runtime.get(SessionDirectoryToken),
          query,
          limit,
        );
        sendJson(response, 200, { hits });
        return;
      }
      const exportMatch = /^\/api\/sessions\/([^/]+)\/export$/.exec(url.pathname);
      if (request.method === "GET" && exportMatch) {
        const sessionId = decodeURIComponent(exportMatch[1]!);
        const session = await runtime.get(SessionStoreToken).get(sessionId);
        if (!session) {
          sendJson(response, 404, { error: "Session not found." });
          return;
        }
        const title = await readPersistentSessionTitle(
          runtime.get(SessionDirectoryToken),
          sessionId,
        );
        const fallbackTitle = session.messages.find((message) => message.role === "user")?.content;
        const filename = `${title ?? fallbackTitle?.slice(0, 60) ?? "conversation"}.md`;
        sendJson(response, 200, {
          filename,
          content: exportSessionMarkdown(session, title),
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/sessions") {
        const sessionId = randomUUID();
        const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
        sendJson(response, 201, { session });
        return;
      }
      const abortMatch = /^\/api\/sessions\/([^/]+)\/abort$/.exec(url.pathname);
      const steerMatch = /^\/api\/sessions\/([^/]+)\/steer$/.exec(url.pathname);
      if (request.method === "POST" && steerMatch) {
        const sessionId = decodeURIComponent(steerMatch[1]!);
        const body = await readJson(request);
        if (typeof body.message !== "string" || !body.message.trim()) {
          sendJson(response, 400, { error: "A non-empty message is required." });
          return;
        }
        if (body.message.length > 20_000) {
          sendJson(response, 413, { error: "Steer messages are limited to 20,000 characters." });
          return;
        }
        const result = steeringQueue.enqueue(sessionId, body.message.trim());
        if (result === "inactive") {
          sendJson(response, 409, { error: "This session has no active run to steer." });
          return;
        }
        if (result === "full") {
          sendJson(response, 429, { error: "The steer queue is full." });
          return;
        }
        sendJson(response, 202, { queued: true });
        return;
      }
      if (request.method === "POST" && abortMatch) {
        const sessionId = decodeURIComponent(abortMatch[1]!);
        const aborted = activeRuns.abort(sessionId, "Run cancelled by the user.");
        if (!aborted) {
          sendJson(response, 200, { aborted: false });
          return;
        }
        sendJson(response, 202, { aborted: true });
        return;
      }
      const branchMatch = /^\/api\/sessions\/([^/]+)\/branch$/.exec(url.pathname);
      if (request.method === "POST" && branchMatch) {
        const sourceId = decodeURIComponent(branchMatch[1]!);
        if (activeRuns.has(sourceId) || mutatingSessions.has(sourceId)) {
          sendJson(response, 409, { error: "Stop the active run before branching this session." });
          return;
        }

        mutatingSessions.add(sourceId);
        try {
          const source = await runtime.get(SessionStoreToken).get(sourceId);
          if (!source) {
            sendJson(response, 404, { error: "Session not found." });
            return;
          }
          const session = await branchPersistentSession(
            runtime.get(SessionDirectoryToken),
            source,
          );
          sendJson(response, 201, {
            session: {
              ...session,
              title: await readPersistentSessionTitle(
                runtime.get(SessionDirectoryToken),
                session.id,
              ),
            },
          });
        } finally {
          mutatingSessions.delete(sourceId);
        }
        return;
      }

      const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname);
      if (request.method === "PATCH" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const body = await readJson(request);
        if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 100) {
          sendJson(response, 400, { error: "A title between 1 and 100 characters is required." });
          return;
        }
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        mutatingSessions.add(sessionId);
        try {
          const directory = runtime.get(SessionDirectoryToken);
          const session = await runtime.get(SessionStoreToken).get(sessionId);
          if (!session) {
            sendJson(response, 404, { error: "Session not found." });
            return;
          }
          const title = body.title.trim();
          await writePersistentSessionTitle(directory, sessionId, title);
          sendJson(response, 200, { title });
        } finally {
          mutatingSessions.delete(sessionId);
        }
        return;
      }
      if (request.method === "DELETE" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const body = await readJson(request);
        if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "Stop the active run before deleting this session." });
          return;
        }

        mutatingSessions.add(sessionId);
        try {
          const session = await runtime.get(SessionStoreToken).get(sessionId);
          if (!session) {
            sendJson(response, 404, { error: "Session not found." });
            return;
          }
          const deleted = await deletePersistentSession(
            runtime.get(SessionDirectoryToken),
            sessionId,
          );
          if (!deleted) {
            sendJson(response, 404, { error: "Session not found." });
            return;
          }

          const result: { deleted: true; activeSessionId?: string } = { deleted: true };
          if (body.activeSessionId === sessionId) {
            const replacementId = randomUUID();
            await runtime.get(SessionStoreToken).getOrCreate(replacementId);
            result.activeSessionId = replacementId;
          }
          sendJson(response, 200, result);
        } finally {
          mutatingSessions.delete(sessionId);
        }
        return;
      }
      if (request.method === "GET" && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const session = await runtime.get(SessionStoreToken).get(sessionId);
        if (!session) {
          sendJson(response, 404, { error: "Session not found." });
          return;
        }
        sendJson(response, 200, {
          session: {
            ...session,
            title: await readPersistentSessionTitle(
              runtime.get(SessionDirectoryToken),
              sessionId,
            ),
          },
        });
        return;
      }
      const runMatch = /^\/api\/sessions\/([^/]+)\/run$/.exec(url.pathname);
      if (request.method === "POST" && runMatch) {
        const sessionId = decodeURIComponent(runMatch[1]!);
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        const body = await readJson(request);
        if (typeof body.message !== "string" || !body.message.trim()) {
          sendJson(response, 400, { error: "A non-empty message is required." });
          return;
        }
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        const controller = new AbortController();
        if (!activeRuns.register(sessionId, controller)) {
          sendJson(response, 409, { error: "This session already has an active run." });
          return;
        }
        steeringQueue.begin(sessionId);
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
          steeringQueue.finish(sessionId);
          activeRuns.finish(sessionId, controller);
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
        sendJson(response, error instanceof RangeError ? 413 : error instanceof z.ZodError || error instanceof TypeError ? 400 : 500, {
          error: isError(error) ? error.message : String(error),
        });
      }
    }
  });

  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    automationScheduler.stop();
    unsubscribeApprovals();
    approvals.close();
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
  automationScheduler.start();
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`VibeHarness server listening at http://${host}:${actualPort}`);

  return {
    port: actualPort,
    close: async () => {
      automationScheduler.stop();
      unsubscribeApprovals();
      activeRuns.abortAll("Agent server is shutting down.");
      for (const client of eventClients) client.end();
      eventClients.clear();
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
