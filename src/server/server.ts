import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ModelProviderToken,
  ModelFallbackPolicyToken,
  SessionStoreToken,
  SubagentRunnerToken,
  ToolCatalogToken,
} from "@vibeharness/sdk";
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
  generateCommitMessage,
  createGitBranch,
  discardGitPaths,
  getGitDiff,
  getStagedCommitContext,
  GitUnavailableError,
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
  listWorkspaceCheckpoints,
  appendTurnEnded,
  appendTurnStarted,
  appendApprovalRequested,
  appendApprovalResolved,
  appendQueuedPrompt,
  readCompactionHistory,
  readTurnHistory,
  readPartialResponse,
  readQueuedPrompts,
  recoverInterruptedTurns,
  settleQueuedPrompt,
  clearPartialResponse,
  readPersistentSessionModel,
  readPersistentSessionTraceId,
  readPersistentSessionTitle,
  searchPersistentSessions,
  summarizePersistentSessionUsage,
  SessionDirectoryToken,
  CacheDiagnosticsToken,
  SteeringQueueToken,
  WorkflowSessionToken,
  SubagentToolPolicyToken,
  parseConfiguredProvider,
  readProviderSettings,
  saveProviderSettings,
  writePersistentSessionModel,
  writePersistentSessionTitle,
  saveAgentArchitecture,
  createWorkflowSeed,
  readWorkflowDocument,
  listWorkflowProfiles,
  createWorkflowProfile,
  renameWorkflowProfile,
  deleteWorkflowProfile,
  restoreWorkspaceCheckpoint,
  saveWorkflowDocument,
  addApprovalRule,
  clearApprovalRules,
  matchApprovalRule,
  readApprovalRules,
  removeApprovalRule,
  assessCommandRisk,
  type WorkflowProfile,
  createWorkspaceWatcher,
  previewToolDiff,
  readChildContexts,
  LearningServiceToken,
  appendPersistentSessionUsage,
} from "@vibeharness/agent";
import { ApprovalBroker, AskUserBroker } from "./Approvals/module.js";
import { ActiveRuns } from "./Runtime/module.js";
import { generateAndSaveSessionTitle } from "./Sessions/module.js";
import {
  readProviderFallbackSetting,
  writeProviderFallbackSetting,
} from "./Providers/module.js";
import {
  createScheduler,
  type AutomationRecord,
  type AutomationScheduler,
} from "./Automations/module.js";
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

export async function startServer(options: {
  readonly port?: number;
  readonly host?: string;
  readonly askUserTimeoutMs?: number;
  readonly commitMessageGenerator?: typeof generateCommitMessage;
} = {}): Promise<RunningServer> {
  const workspaceRoot = resolve(
    process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
  );
  const configRoot = process.env.VIBEHARNESS_CONFIG_DIR
    ?? process.env.XDG_CONFIG_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".config");
  const learningSettingsPath = join(configRoot, "VibeHarness", "learning.json");
  const providerFallbackSettingsPath = join(
    configRoot,
    "VibeHarness",
    "provider-fallback.json",
  );
  let learningEnabled = process.env.VIBEHARNESS_SELF_LEARNING === "1";
  try {
    const saved: unknown = JSON.parse(await readFile(learningSettingsPath, "utf8"));
    if (typeof saved === "object" && saved !== null && "enabled" in saved
      && typeof saved.enabled === "boolean") learningEnabled = saved.enabled;
  } catch {
    // First launch and invalid preferences fall back to the environment default.
  }
  const providerFallbackDefault = process.env.VIBEHARNESS_PROVIDER_FALLBACK === "true";
  let providerFallbackEnabled = await readProviderFallbackSetting(
    providerFallbackSettingsPath,
    providerFallbackDefault,
  );
  const approvals = new ApprovalBroker();
  const askUsers = new AskUserBroker(options.askUserTimeoutMs);
  const eventClients = new Set<ServerResponse>();
  const activeRuns = new ActiveRuns();
  const mutatingSessions = new Set<string>();
  const titleGenerations = new Map<string, Promise<void>>();
  const broadcast = (event: string, value: unknown): void => {
    for (const client of eventClients) {
      if (!client.writableEnded) sse(client, event, value);
    }
  };
  const startSessionTitle = (
    sessionId: string,
    userMessage: string,
    model: string | undefined,
    signal: AbortSignal,
  ): void => {
    if (titleGenerations.has(sessionId)) return;
    const task = (async () => {
      try {
        const directory = runtime.get(SessionDirectoryToken);
        if (await readPersistentSessionTitle(directory, sessionId)) return;
        const title = await generateAndSaveSessionTitle({
          sessionId,
          directory,
          sessions: runtime.get(SessionStoreToken),
          provider: runtime.get(ModelProviderToken),
          ...(model === undefined ? {} : { model }),
          userMessage,
          signal,
        });
        if (title) broadcast("session-title", { sessionId, title });
      } catch {
        // Session titles are best-effort and never affect the main Agent turn.
      }
    })().finally(() => {
      titleGenerations.delete(sessionId);
    });
    titleGenerations.set(sessionId, task);
  };
  const harness = await createAgentHarness({
    learningEnabled,
    watch: process.env.VIBEHARNESS_WATCH === "1",
    approveTool: async (request) => {
      const argumentsValue = typeof request.arguments === "object" && request.arguments !== null
        ? request.arguments as Record<string, unknown>
        : {};
      const command = request.tool === "exec" && typeof argumentsValue.command === "string"
        ? argumentsValue.command
        : undefined;
      if (command !== undefined && !assessCommandRisk(command)) {
        try {
          const rules = await readApprovalRules(workspaceRoot);
          if (matchApprovalRule(rules, { tool: request.tool, command })) return true;
        } catch {
          // Invalid or unsafe rule storage falls back to interactive approval.
        }
      }
      const preview = await previewToolDiff(workspaceRoot, request.tool, request.arguments);
      return approvals.request(request, preview);
    },
    requestUserInput: (request) => askUsers.request(request),
    linkSubagentSession: (child, parent, controller) => {
      if (!activeRuns.register(child, controller)) {
        throw new Error(`Subagent session '${child}' already has an active run.`);
      }
      const unlinkApproval = approvals.linkSession(child, parent);
      const unlinkAskUser = askUsers.linkSession(child, parent);
      return () => {
        activeRuns.finish(child, controller);
        unlinkApproval();
        unlinkAskUser();
      };
    },
    onSubagentProgress: (event) => broadcast("subagent", event),
  });
  const runtime = harness.runtime;
  const fallbackPolicy = runtime.get(ModelFallbackPolicyToken);
  fallbackPolicy.setEnabled?.(providerFallbackEnabled);
  const steeringQueue = runtime.get(SteeringQueueToken);
  const guiDirectory = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../build/gui");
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
    void appendApprovalRequested(
      runtime.get(SessionDirectoryToken),
      approval.sourceSessionId,
      {
        runId: approval.runId,
        approvalId: approval.approvalId,
        tool: approval.tool,
      },
    ).catch((error: unknown) => {
      console.error("Could not persist approval request in the Agent turn journal.", error);
    });
  });
  const unsubscribeApprovalSettled = approvals.subscribeSettled(({ approval, approved, reason }) => {
    void appendApprovalResolved(
      runtime.get(SessionDirectoryToken),
      approval.sourceSessionId,
      {
        runId: approval.runId,
        approvalId: approval.approvalId,
        approved,
        reason,
      },
    ).catch((error: unknown) => {
      console.error("Could not persist approval decision in the Agent turn journal.", error);
    });
  });
  const unsubscribeAskUsers = askUsers.subscribe((ask) => {
    broadcast("ask_user", ask);
  });
  const unsubscribeAskUserResolutions = askUsers.subscribeSettled((ask) => {
    broadcast("ask_user_resolved", ask);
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
      if (request.method === "POST" && url.pathname === "/api/git/commit-message") {
        const body = await readJson(request);
        if (body.sessionId !== undefined
          && (typeof body.sessionId !== "string" || body.sessionId.length > 200)) {
          sendJson(response, 400, { error: "sessionId must be a string no longer than 200 characters." });
          return;
        }
        if (body.model !== undefined
          && (typeof body.model !== "string" || body.model.length > 200)) {
          sendJson(response, 400, { error: "model must be a string no longer than 200 characters." });
          return;
        }
        let context: Awaited<ReturnType<typeof getStagedCommitContext>>;
        try {
          context = await getStagedCommitContext(workspaceRoot);
        } catch (error) {
          if (error instanceof GitUnavailableError) {
            sendJson(response, 409, { error: error.message });
            return;
          }
          throw error;
        }
        const sessionModel = typeof body.sessionId === "string"
          ? await readPersistentSessionModel(
              runtime.get(SessionDirectoryToken),
              body.sessionId,
            )
          : undefined;
        const message = await (options.commitMessageGenerator ?? generateCommitMessage)({
          provider: runtime.get(ModelProviderToken),
          ...(sessionModel || typeof body.model === "string"
            ? { model: sessionModel ?? body.model as string }
            : {}),
          context,
        });
        sendJson(response, 200, { message });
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
      if (request.method === "GET" && url.pathname === "/api/learning") {
        sendJson(response, 200, { enabled: runtime.get(LearningServiceToken).isEnabled() });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/provider-fallback") {
        sendJson(response, 200, { enabled: fallbackPolicy.enabled() });
        return;
      }
      if (request.method === "PUT" && url.pathname === "/api/provider-fallback") {
        const body = await readJson(request);
        if (typeof body.enabled !== "boolean") {
          sendJson(response, 400, { error: "enabled must be a boolean." });
          return;
        }
        await writeProviderFallbackSetting(providerFallbackSettingsPath, body.enabled);
        providerFallbackEnabled = body.enabled;
        fallbackPolicy.setEnabled?.(providerFallbackEnabled);
        sendJson(response, 200, { enabled: providerFallbackEnabled });
        return;
      }
      if (request.method === "PUT" && url.pathname === "/api/learning") {
        const body = await readJson(request);
        if (typeof body.enabled !== "boolean") {
          sendJson(response, 400, { error: "enabled must be a boolean." });
          return;
        }
        const directory = join(configRoot, "VibeHarness");
        await mkdir(directory, { recursive: true });
        const temporaryPath = `${learningSettingsPath}.${randomUUID()}.tmp`;
        await writeFile(temporaryPath, JSON.stringify({ enabled: body.enabled }, null, 2), {
          encoding: "utf8",
          mode: 0o600,
        });
        await rename(temporaryPath, learningSettingsPath);
        learningEnabled = body.enabled;
        runtime.get(LearningServiceToken).setEnabled(learningEnabled);
        sendJson(response, 200, { enabled: learningEnabled });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/learning/items") {
        sendJson(response, 200, await runtime.get(LearningServiceToken).snapshot());
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/learning/consolidate") {
        const body = await readJson(request);
        if (typeof body.sessionId !== "string" || !body.sessionId.trim()) {
          sendJson(response, 400, { error: "sessionId is required." });
          return;
        }
        const session = await runtime.get(SessionStoreToken).get(body.sessionId);
        if (!session) {
          sendJson(response, 404, { error: "Session not found." });
          return;
        }
        const provider = runtime.get(ModelProviderToken);
        const model = await readPersistentSessionModel(
          runtime.get(SessionDirectoryToken),
          session.id,
        );
        const usageRunId = randomUUID();
        const result = await runtime.get(LearningServiceToken).consolidate({
          sessionId: session.id,
          messages: session.messages,
          ...(model ? { model } : {}),
          onUsage: async (usage) => {
            await appendPersistentSessionUsage(
              runtime.get(SessionDirectoryToken),
              session.id,
              {
                ...usage,
                source: "learning",
                runId: usageRunId,
                roundId: "manual-consolidation",
                providerId: provider.id,
                model: model ?? "default",
              },
            );
          },
        });
        sendJson(response, 200, {
          applied: result?.applied ?? [],
          rejected: result?.rejected ?? [],
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/learning/skill") {
        const body = await readJson(request);
        if (!(["delete", "reactivate", "rollback"] as unknown[]).includes(body.action)
          || !(["user", "project"] as unknown[]).includes(body.scope)
          || typeof body.name !== "string" || !body.name.trim()) {
          sendJson(response, 400, { error: "A valid action, scope, and skill name are required." });
          return;
        }
        const ok = await runtime.get(LearningServiceToken).manageSkill(
          body.action as "delete" | "reactivate" | "rollback",
          body.scope as "user" | "project",
          body.name,
        );
        sendJson(response, 200, { ok });
        return;
      }
      if (request.method === "DELETE" && url.pathname === "/api/learning/items") {
        sendJson(response, 200, await runtime.get(LearningServiceToken).clear());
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
      if (request.method === "GET" && url.pathname === "/api/workflow/selection") {
        const sessionId = url.searchParams.get("sessionId")?.trim();
        if (!sessionId || sessionId.length > 200) {
          sendJson(response, 400, { error: "Invalid session id." });
          return;
        }
        const profile = await runtime.get(WorkflowSessionToken).selectedProfile(sessionId);
        sendJson(response, 200, { sessionId, profile });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/workflow/selection") {
        const body = z.object({
          sessionId: z.string().trim().min(1).max(200),
          profile: z.string().regex(/^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/),
        }).parse(await readJson(request));
        const selected = await runtime.get(WorkflowSessionToken).selectProfile(
          body.sessionId,
          body.profile as WorkflowProfile,
        );
        if (!selected) {
          sendJson(response, 409, { error: "The workflow profile cannot change during an active run." });
          return;
        }
        sendJson(response, 200, { sessionId: body.sessionId, profile: body.profile });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/workflow/profiles") {
        sendJson(response, 200, { profiles: await listWorkflowProfiles(workspaceRoot) });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/workflow/tools") {
        const role = url.searchParams.get("role")?.trim() || "custom";
        if (role !== "root" && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(role)) {
          sendJson(response, 400, { error: "Invalid workflow role." });
          return;
        }
        const catalog = runtime.get(ToolCatalogToken);
        let tools: string[];
        if (role === "root") {
          tools = [
            ...catalog.list("task"),
            ...catalog.list("meta"),
          ].map((tool) => tool.definition.name).sort();
        } else {
          const sessionId = `workflow-tool-list-${randomUUID()}`;
          const policy = runtime.get(SubagentToolPolicyToken);
          const available = catalog.list("task").map((tool) => tool.definition.name);
          policy.begin(sessionId, role);
          tools = [...policy.allowedTools(sessionId, available) ?? []].sort();
          policy.finish(sessionId);
        }
        sendJson(response, 200, { role, tools });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/workflow/roles") {
        const architecture = await readAgentArchitecture(workspaceRoot);
        const roles = architecture.roles.map(({ id, name, instructions, maxTokens, maxToolCalls }) => ({
          id,
          name,
          instructions,
          maxTokens,
          maxToolCalls,
        }));
        if (!roles.some((role) => role.id === "custom")) {
          const general = architecture.roles.find((role) => role.id === "general")
            ?? architecture.roles[0]!;
          roles.push({
            id: "custom",
            name: "自定义角色",
            instructions: "遵循当前工作流节点的角色指令，完成分配的任务并提交可验证结果。",
            maxTokens: general.maxTokens,
            maxToolCalls: general.maxToolCalls,
          });
        }
        sendJson(response, 200, {
          roles,
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/workflow/profiles") {
        const body = z.object({
          name: z.string().trim().min(1).max(80),
          cloneFrom: z.string().regex(/^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/).optional(),
        }).parse(await readJson(request));
        const result = await createWorkflowProfile(
          workspaceRoot,
          body.name,
          (body.cloneFrom as WorkflowProfile | undefined) ?? "standard",
        );
        sendJson(response, 201, result);
        return;
      }
      if (request.method === "PATCH" && url.pathname === "/api/workflow/profiles") {
        const body = z.object({
          profile: z.string().regex(/^custom-[a-z0-9][a-z0-9-]{0,39}$/),
          name: z.string().trim().min(1).max(80),
        }).parse(await readJson(request));
        const document = await renameWorkflowProfile(
          workspaceRoot,
          body.profile as WorkflowProfile,
          body.name,
        );
        sendJson(response, 200, { profile: body.profile, document });
        return;
      }
      if (request.method === "DELETE" && url.pathname === "/api/workflow/profiles") {
        const profile = url.searchParams.get("profile") ?? "";
        if (!/^custom-[a-z0-9][a-z0-9-]{0,39}$/.test(profile)) {
          sendJson(response, 400, { error: "Only custom workflow profiles can be deleted." });
          return;
        }
        const deleted = await deleteWorkflowProfile(workspaceRoot, profile as WorkflowProfile);
        sendJson(response, deleted ? 200 : 404, { deleted });
        return;
      }
      if (url.pathname === "/api/workflow") {
        const rawProfile = url.searchParams.get("profile") ?? "standard";
        if (!/^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/.test(rawProfile)) {
          sendJson(response, 400, { error: "Invalid workflow profile." });
          return;
        }
        const profile = rawProfile as WorkflowProfile;
        if (request.method === "GET") {
          const wantsSeed = url.searchParams.get("seed") === "true";
          if (wantsSeed && profile.startsWith("custom-")) {
            sendJson(response, 400, {
              error: "Custom workflow profiles do not have a built-in seed.",
            });
            return;
          }
          const document = wantsSeed
            ? createWorkflowSeed(profile)
            : await readWorkflowDocument(workspaceRoot, profile);
          sendJson(response, 200, { profile, document });
          return;
        }
        if (request.method === "PUT") {
          const document = await saveWorkflowDocument(
            await readJson(request),
            workspaceRoot,
            profile,
          );
          const applied = await runtime.get(WorkflowSessionToken).reloadProfile(profile);
          sendJson(response, 200, { profile, document, ...applied });
          return;
        }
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
      const subagentHistoryMatch = /^\/api\/sessions\/([^/]+)\/subagents$/.exec(url.pathname);
      if (request.method === "GET" && subagentHistoryMatch) {
        const parentSessionId = decodeURIComponent(subagentHistoryMatch[1]!);
        const parentSession = await runtime.get(SessionStoreToken).get(parentSessionId);
        if (!parentSession) {
          sendJson(response, 404, { error: "Parent session not found." });
          return;
        }
        const contexts = await readChildContexts(runtime.get(SessionDirectoryToken));
        const runs = contexts
          .filter((child) => child.parentSessionId === parentSessionId)
          .flatMap((child) => {
            const latest = child.runs.at(-1);
            return [{
              parentSessionId,
              parentCallId: child.parentCallId,
              childSessionId: child.sessionId,
              runId: latest?.runId ?? "",
              role: child.roleName,
              task: latest?.task ?? child.task,
              status: latest?.status ?? "interrupted",
              background: latest?.background ?? false,
              startedAt: latest?.startedAt ?? child.createdAt,
              output: latest?.summary ?? "",
              toolCalls: latest?.toolCalls ?? 0,
              ...(latest?.durationMs === undefined
                ? {}
                : { durationMs: latest.durationMs }),
              ...(latest?.error === undefined ? {} : { error: latest.error }),
              ...(latest?.usage === undefined ? {} : { usage: latest.usage }),
              ...(latest?.childResult === undefined
                ? {}
                : { childResult: latest.childResult }),
            }];
          })
          .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
        sendJson(response, 200, { runs });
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
          { limit },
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
      const checkpointMatch = /^\/api\/sessions\/([^/]+)\/checkpoints(?:\/([^/]+)\/restore)?$/.exec(url.pathname);
      if (checkpointMatch) {
        const sessionId = decodeURIComponent(checkpointMatch[1]!);
        let session = await runtime.get(SessionStoreToken).get(sessionId);
        if (!session) {
          sendJson(response, 404, { error: "Session not found." });
          return;
        }
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const checkpointId = checkpointMatch[2]
          ? decodeURIComponent(checkpointMatch[2])
          : undefined;
        if (request.method === "GET" && checkpointId === undefined) {
          sendJson(response, 200, {
            checkpoints: await listWorkspaceCheckpoints(sessionsDirectory, sessionId),
          });
          return;
        }
        if (request.method === "POST" && checkpointId !== undefined) {
          if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
            sendJson(response, 409, { error: "Stop the active run before restoring a checkpoint." });
            return;
          }
          mutatingSessions.add(sessionId);
          try {
            const checkpoint = await restoreWorkspaceCheckpoint({
              sessionsDirectory,
              sessionId,
              checkpointId,
              workspaceRoot,
            });
            broadcast("checkpoint-restored", { sessionId, checkpointId });
            sendJson(response, 200, { checkpoint });
          } catch (error) {
            const message = isError(error) ? error.message : String(error);
            sendJson(response, message === "The requested checkpoint does not exist." ? 404 : 409, {
              error: message,
            });
          } finally {
            mutatingSessions.delete(sessionId);
          }
          return;
        }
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
        const message = body.message.trim();
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const queuedId = typeof body.queueId === "string" && body.queueId.trim()
          ? body.queueId.trim()
          : randomUUID();
        if (queuedId.length > 200) {
          sendJson(response, 400, { error: "Queued prompt id is too long." });
          return;
        }
        if (body.queueId !== undefined) {
          const existing = (await readQueuedPrompts(sessionsDirectory, sessionId))
            .find((item) => item.id === queuedId);
          if (!existing || existing.text !== message) {
            sendJson(response, 404, { error: "Recovered queued prompt not found." });
            return;
          }
        } else {
          await appendQueuedPrompt(sessionsDirectory, sessionId, {
            id: queuedId,
            text: message,
          });
        }
        const result = steeringQueue.enqueue(sessionId, message, queuedId);
        if (result === "inactive") {
          if (body.queueId === undefined) {
            await settleQueuedPrompt(sessionsDirectory, sessionId, {
              id: queuedId,
              outcome: "discarded",
            });
          }
          sendJson(response, 409, { error: "This session has no active run to steer." });
          return;
        }
        if (result === "full") {
          if (body.queueId === undefined) {
            await settleQueuedPrompt(sessionsDirectory, sessionId, {
              id: queuedId,
              outcome: "discarded",
            });
          }
          sendJson(response, 429, { error: "The steer queue is full." });
          return;
        }
        askUsers.cancelSession(sessionId);
        sendJson(response, 202, { queued: true, queueId: queuedId });
        return;
      }
      const queuedPromptMatch = /^\/api\/sessions\/([^/]+)\/queued-prompts\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && queuedPromptMatch) {
        const sessionId = decodeURIComponent(queuedPromptMatch[1]!);
        const queuedId = decodeURIComponent(queuedPromptMatch[2]!);
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const pending = (await readQueuedPrompts(sessionsDirectory, sessionId))
          .some((item) => item.id === queuedId);
        if (!pending) {
          sendJson(response, 404, { error: "Queued prompt not found." });
          return;
        }
        const removedFromActiveQueue = steeringQueue.discard(sessionId, queuedId);
        if (removedFromActiveQueue === "missing" && activeRuns.has(sessionId)) {
          sendJson(response, 409, { error: "Queued prompt is already being delivered." });
          return;
        }
        await settleQueuedPrompt(sessionsDirectory, sessionId, {
          id: queuedId,
          outcome: "discarded",
        });
        sendJson(response, 200, { removed: true });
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
      const subagentContinueMatch =
        /^\/api\/sessions\/([^/]+)\/subagent-continue$/.exec(url.pathname);
      if (request.method === "POST" && subagentContinueMatch) {
        const sessionId = decodeURIComponent(subagentContinueMatch[1]!);
        const body = await readJson(request);
        if (typeof body.message !== "string" || !body.message.trim()) {
          sendJson(response, 400, { error: "A non-empty continuation message is required." });
          return;
        }
        if (body.message.length > 8_000) {
          sendJson(response, 413, { error: "Continuation messages are limited to 8000 characters." });
          return;
        }
        if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This child session already has an active operation." });
          return;
        }
        const childSession = await runtime.get(SessionStoreToken).get(sessionId);
        if (!childSession) {
          sendJson(response, 404, { error: "Child session not found." });
          return;
        }
        const runner = runtime.get(SubagentRunnerToken);
        if (!runner.continueSession) {
          sendJson(response, 501, { error: "This Agent runtime does not support child continuation." });
          return;
        }

        const runId = randomUUID();
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        mutatingSessions.add(sessionId);
        try {
          await appendTurnStarted(sessionsDirectory, sessionId, { runId });
        } catch (error) {
          sendJson(response, 500, {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        } finally {
          mutatingSessions.delete(sessionId);
        }

        steeringQueue.begin(sessionId);
        let turnStatus: "completed" | "aborted" | "error" = "completed";
        let turnError: string | undefined;
        try {
          const result = await runner.continueSession(
            sessionId,
            body.message.trim(),
            { runId },
          );
          const status = (result as typeof result & {
            readonly status?: "completed" | "failed" | "aborted";
          }).status;
          if (status === "aborted") turnStatus = "aborted";
          else if (status === "failed") turnStatus = "error";
          sendJson(response, 200, result);
        } catch (error) {
          turnStatus = "error";
          turnError = error instanceof Error ? error.message : String(error);
          sendJson(response, turnError.includes("role context is unavailable") ? 409 : 500, {
            error: turnError,
          });
        } finally {
          try {
            await appendTurnEnded(sessionsDirectory, sessionId, {
              runId,
              status: turnStatus,
              ...(turnError === undefined ? {} : { error: turnError }),
            });
          } catch (error) {
            console.error("Could not close the child continuation turn journal.", error);
          } finally {
            steeringQueue.finish(sessionId);
          }
        }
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
              model: await readPersistentSessionModel(
                runtime.get(SessionDirectoryToken),
                session.id,
              ),
              traceId: await readPersistentSessionTraceId(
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

      const modelMatch = /^\/api\/sessions\/([^/]+)\/model$/.exec(url.pathname);
      if (request.method === "PUT" && modelMatch) {
        const sessionId = decodeURIComponent(modelMatch[1]!);
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        mutatingSessions.add(sessionId);
        try {
          const session = await runtime.get(SessionStoreToken).get(sessionId);
          if (!session) {
            sendJson(response, 404, { error: "Session not found." });
            return;
          }
          const body = await readJson(request);
          if (typeof body.model !== "string" || !body.model.trim() || body.model.trim().length > 300) {
            sendJson(response, 400, { error: "A model id between 1 and 300 characters is required." });
            return;
          }
          const model = body.model.trim();
          await writePersistentSessionModel(runtime.get(SessionDirectoryToken), sessionId, model);
          sendJson(response, 200, { model });
        } finally {
          mutatingSessions.delete(sessionId);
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
        let session = await runtime.get(SessionStoreToken).get(sessionId);
        if (!session) {
          sendJson(response, 404, { error: "Session not found." });
          return;
        }
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const turns = activeRuns.has(sessionId)
          ? await readTurnHistory(sessionsDirectory, sessionId)
          : await recoverInterruptedTurns(sessionsDirectory, sessionId);
        if (!activeRuns.has(sessionId)) {
          const partial = await readPartialResponse(sessionsDirectory, sessionId);
          if (partial) {
            const partialTurn = turns.find((turn) => turn.runId === partial.runId);
            if (partialTurn?.status && partialTurn.status !== "completed") {
              let lastUserIndex = -1;
              for (const [index, message] of session.messages.entries()) {
                if (message.role === "user") lastUserIndex = index;
              }
              const alreadyPersisted = session.messages
                .slice(lastUserIndex + 1)
                .some((message) => message.role === "assistant" && message.content === partial.content);
              if (partial.content.trim() && !alreadyPersisted) {
                await runtime.get(SessionStoreToken).append(sessionId, {
                  role: "assistant",
                  content: partial.content,
                });
                session = await runtime.get(SessionStoreToken).get(sessionId) ?? session;
              }
              await clearPartialResponse(sessionsDirectory, sessionId).catch(() => undefined);
            } else if (partialTurn?.status || !partialTurn) {
              await clearPartialResponse(sessionsDirectory, sessionId).catch(() => undefined);
            }
          }
        }
        const compactions = await readCompactionHistory(sessionsDirectory, sessionId);
        const queuedPrompts = await readQueuedPrompts(sessionsDirectory, sessionId);
        const selectedModel = await readPersistentSessionModel(
          sessionsDirectory,
          sessionId,
        );
        const usage = await summarizePersistentSessionUsage(
          sessionsDirectory,
          sessionId,
          {
            messages: session.messages,
            ...(selectedModel === undefined ? {} : { selectedModel }),
          },
        );
        sendJson(response, 200, {
          session: {
            ...session,
            title: await readPersistentSessionTitle(
              sessionsDirectory,
              sessionId,
            ),
            model: selectedModel,
            traceId: await readPersistentSessionTraceId(sessionsDirectory, sessionId),
            turns,
            compactions,
            queuedPrompts,
            usage,
          },
        });
        return;
      }
      const runMatch = /^\/api\/sessions\/([^/]+)\/run$/.exec(url.pathname);
      if (request.method === "POST" && runMatch) {
        const sessionId = decodeURIComponent(runMatch[1]!);
        const childRunner = runtime.get(SubagentRunnerToken);
        if (
          sessionId.startsWith("subagent-")
          && !childRunner.isChildSession?.(sessionId)
        ) {
          sendJson(response, 409, {
            error: "This child session's role context is unavailable; use its parent Agent to start a new child task.",
          });
          return;
        }
        if (childRunner.isChildSession?.(sessionId)) {
          sendJson(response, 409, {
            error: "Child sessions must be continued through the parent Agent's Subagents panel.",
          });
          return;
        }
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        const body = await readJson(request);
        if (typeof body.message !== "string" || !body.message.trim()) {
          sendJson(response, 400, { error: "A non-empty message is required." });
          return;
        }
        const requestedModel = typeof body.model === "string" ? body.model.trim() : undefined;
        if (requestedModel !== undefined && (!requestedModel || requestedModel.length > 300)) {
          sendJson(response, 400, { error: "A model id between 1 and 300 characters is required." });
          return;
        }
        if (activeRuns.has(sessionId)) {
          sendJson(response, 409, { error: "This session already has an active run." });
          return;
        }
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const queuedPromptId = typeof body.queuedPromptId === "string"
          ? body.queuedPromptId.trim()
          : undefined;
        if (queuedPromptId) {
          const pending = (await readQueuedPrompts(sessionsDirectory, sessionId))
            .find((item) => item.id === queuedPromptId);
          if (!pending || pending.text !== body.message.trim()) {
            sendJson(response, 409, { error: "Recovered queued prompt changed; refresh the session." });
            return;
          }
        }
        mutatingSessions.add(sessionId);
        let selectedModel: string | undefined;
        try {
          if (requestedModel) {
            await writePersistentSessionModel(sessionsDirectory, sessionId, requestedModel);
          }
          selectedModel = requestedModel
            ?? await readPersistentSessionModel(sessionsDirectory, sessionId);
        } finally {
          mutatingSessions.delete(sessionId);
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
        const startedAt = Date.now();
        let firstTokenAt: number | undefined;
        let recoveredPromptDelivered = false;
        let turnStatus: "completed" | "aborted" | "error" | "budget_exhausted" = "completed";
        let turnError: string | undefined;
        try {
          const storedSession = await runtime.get(SessionStoreToken).get(sessionId);
          const firstMessage = storedSession?.messages.find((message) => message.role === "user")?.content
            ?? body.message.trim();
          startSessionTitle(
            sessionId,
            firstMessage,
            selectedModel,
            controller.signal,
          );
        } catch {
          // Title generation setup is best-effort; the turn remains independent.
        }
        try {
          await appendTurnStarted(sessionsDirectory, sessionId, {
            runId,
            ...(selectedModel === undefined ? {} : { model: selectedModel }),
          });
          for await (const event of runtime.run({
            sessionId,
            runId,
            message: body.message,
            ...(selectedModel === undefined ? {} : { model: selectedModel }),
            signal: controller.signal,
            budget: { maxTokens: 100_000, maxToolCalls: 100, deadlineMs: 30 * 60_000 },
          })) {
            if (queuedPromptId && !recoveredPromptDelivered) {
              await settleQueuedPrompt(sessionsDirectory, sessionId, {
                id: queuedPromptId,
                outcome: "delivered",
              });
              recoveredPromptDelivered = true;
            }
            if (response.writableEnded) break;
            if (event.type === "done") turnStatus = "completed";
            if (event.type === "budget_exhausted") turnStatus = "budget_exhausted";
            if (event.type === "error") {
              turnStatus = "error";
              turnError = event.error.message;
            }
            if (event.type === "text_delta" && firstTokenAt === undefined) {
              firstTokenAt = Date.now();
            }
            sse(response, "agent", event);
          }
          if (!response.writableEnded) {
            sse(response, "agent", {
              type: "run_metrics",
              runId,
              usage: runtime.usage(runId),
              cache: runtime.get(CacheDiagnosticsToken).getRun(runId) ?? null,
              durationMs: Date.now() - startedAt,
              timeToFirstTokenMs: firstTokenAt === undefined
                ? null
                : firstTokenAt - startedAt,
            });
          }
        } catch (error) {
          turnStatus = controller.signal.aborted ? "aborted" : "error";
          turnError = error instanceof Error ? error.message : String(error);
          throw error;
        } finally {
          if (controller.signal.aborted) turnStatus = "aborted";
          try {
            await appendTurnEnded(sessionsDirectory, sessionId, {
              runId,
              status: turnStatus,
              ...(turnError === undefined ? {} : { error: turnError }),
            });
          } catch (error) {
            if (!response.writableEnded) {
              sse(response, "turn_journal_error", {
                message: error instanceof Error ? error.message : String(error),
              });
            }
          } finally {
            steeringQueue.finish(sessionId);
            activeRuns.finish(sessionId, controller);
            if (!response.writableEnded) response.end();
          }
        }
        return;
      }
      if (url.pathname === "/api/approval-rules" && request.method === "GET") {
        sendJson(response, 200, {
          workspace: workspaceRoot,
          rules: await readApprovalRules(workspaceRoot),
        });
        return;
      }
      if (url.pathname === "/api/approval-rules" && request.method === "DELETE") {
        if (url.searchParams.get("all") === "1") {
          sendJson(response, 200, {
            workspace: workspaceRoot,
            cleared: await clearApprovalRules(workspaceRoot),
          });
          return;
        }
        const id = url.searchParams.get("id");
        if (!id) {
          sendJson(response, 400, { error: "An approval rule id is required." });
          return;
        }
        sendJson(response, 200, {
          workspace: workspaceRoot,
          removed: await removeApprovalRule(workspaceRoot, id),
        });
        return;
      }

      const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(url.pathname);
      if (request.method === "POST" && approvalMatch) {
        const body = await readJson(request);
        if (typeof body.approved !== "boolean") {
          sendJson(response, 400, { error: "approved must be a boolean." });
          return;
        }
        if (body.remember !== undefined && typeof body.remember !== "boolean") {
          sendJson(response, 400, { error: "remember must be a boolean." });
          return;
        }
        const approvalId = decodeURIComponent(approvalMatch[1]!);
        const pending = approvals.pending(approvalId);
        if (body.remember && (!body.approved || !pending?.remember)) {
          sendJson(response, 400, { error: "This approval cannot be remembered." });
          return;
        }
        const resolved = await approvals.resolve(
          approvalId,
          body.approved,
          body.remember && pending?.remember
            ? async () => {
                const rule = await addApprovalRule(workspaceRoot, {
                  tool: pending.tool,
                  kind: pending.remember!.kind,
                  value: pending.remember!.value,
                });
                return async () => { await removeApprovalRule(workspaceRoot, rule.id); };
              }
            : undefined,
        );
        sendJson(response, resolved ? 200 : 404, { resolved });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/ask-user/pending") {
        const sessionId = url.searchParams.get("sessionId")?.trim();
        if (!sessionId) {
          sendJson(response, 400, { error: "A sessionId is required." });
          return;
        }
        sendJson(response, 200, { asks: askUsers.pendingForSession(sessionId) });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/ask-user/answer") {
        const body = await readJson(request);
        if (typeof body.callId !== "string" || !body.callId.trim()
          || !Array.isArray(body.answers)
          || body.answers.length > 4
          || body.answers.some((answer) => typeof answer !== "string" || answer.length > 2_000)) {
          sendJson(response, 400, { error: "callId and up to four text answers are required." });
          return;
        }
        const answered = askUsers.respond(body.callId, body.answers as string[]);
        sendJson(response, answered ? 200 : 404, { answered });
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
    unsubscribeApprovalSettled();
    approvals.close();
    unsubscribeAskUsers();
    unsubscribeAskUserResolutions();
    askUsers.close();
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
  const workspaceWatcher = createWorkspaceWatcher({
    root: workspaceRoot,
    onChange: (change) => broadcast("workspace-changed", change),
  });
  automationScheduler.start();
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`VibeHarness server listening at http://${host}:${actualPort}`);

  return {
    port: actualPort,
    close: async () => {
      automationScheduler.stop();
      workspaceWatcher.close();
      unsubscribeApprovals();
      unsubscribeApprovalSettled();
      unsubscribeAskUsers();
      unsubscribeAskUserResolutions();
      activeRuns.abortAll("Agent server is shutting down.");
      for (const client of eventClients) client.end();
      eventClients.clear();
      approvals.close();
      askUsers.close();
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
