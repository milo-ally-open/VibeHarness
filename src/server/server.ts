import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as waitForTimeout } from "node:timers/promises";
import {
  ModelFallbackPolicyToken,
  SessionStoreToken,
  SubagentRunnerToken,
  ToolCatalogToken,
} from "@vibeharness/sdk";
import { ModelProviderToken } from "@vibeharness/model";
import { ReloadManagerToken } from "@vibeharness/system/hmr";
import {
  configureDesktopBrowserHost,
  BackgroundJobsToken,
  MemorySettingsServiceToken,
  assertBundledToolRuntimes,
  createAgentHarness,
  generateCommitMessage,
  isSessionModeContextNote,
  appendTurnEnded,
  appendTurnStarted,
  appendApprovalRequested,
  appendApprovalResolved,
  appendQueuedPrompt,
  readQueuedPrompts,
  settleQueuedPrompt,
  readPersistentSessionMetadataBundle,
  readPersistentSessionModel,
  readPersistentSessionMode,
  readPersistentSessionGoal,
  writePersistentSessionGoal,
  updateActivePersistentSessionGoal,
  readPersistentSessionTitle,
  releaseWorkspaceIndexDb,
  retainWorkspaceIndexDb,
  summarizePersistentSessionUsage,
  SessionDirectoryToken,
  CacheDiagnosticsToken,
  SteeringQueueToken,
  writePersistentSessionModel,
  writePersistentSessionTitleIfMissing,
  writePersistentSessionMode,
  WorkflowSessionToken,
  addApprovalRule,
  clearApprovalRules,
  readApprovalRules,
  removeApprovalRule,
  createMultiFolderWorkspaceWatcher,
  parseWorkspaceFoldersEnv,
  WorkspaceFolderRegistryToken,
  withWorkspaceFolder,
  type WorkspaceFolderEntry,
  type WorkspaceFolderInput,
  McpManager,
  type McpClientFactory,
  readMcpConfig,
  mcpEnvironmentNames,
  isSafeMcpCredentialName,
  listSkills,
} from "@vibeharness/agent";
import { ApprovalBroker, AskUserBroker, sessionToolPermissionMode } from "./Approvals/module.js";
import { createHostApprovalHandler } from "./Approvals/permissionApproval.js";
import { SessionPermissionStore } from "./Approvals/sessionPermissionStore.js";
import type { PersistentSessionGoal } from "@vibeharness/agent";
import { ActiveRuns, createRuntimeConfigWatcher } from "./Runtime/module.js";
import { decideGoalContinuation, goalContinuationMessage, goalProviderRecoveryDelay, goalWorkFingerprint } from "./Sessions/goalContinuation.js";
import { isQueuedPromptRecorded } from "./Sessions/queuedPromptDelivery.js";
import {
  generateAndSaveSessionTitle,
  handleSessionReadRoutes,
  handleSessionMutationRoutes,
  MAX_RUN_REQUEST_BYTES,
  parseRunImages,
} from "./Sessions/module.js";
import { handleLearningRoutes } from "./Learning/module.js";
import {
  handleMemoryActivityRoutes,
  handleMemorySettingsRoutes,
  readMemorySettings,
} from "./Memory/module.js";
import { handleGitRoutes } from "./Git/module.js";
import { handleWorkspaceRoutes } from "./Workspace/module.js";
import { handleWorkflowRoutes } from "./Workflow/module.js";
import { handleToolCatalogRoutes } from "./Tools/module.js";
import { handlePromptRoutes } from "./Prompt/promptRoutes.js";
import {
  handleAnthropicRoutes,
  handleDeepSeekRoutes,
  handleGoogleRoutes,
  handleOpenAIRoutes,
  handleProviderRoutes,
} from "./Providers/module.js";
import { readJson, sendJson } from "./Http/module.js";
import { guiAssetMimeType } from "./Http/guiAssetMime.js";
import { handleMcpRoutes } from "./Mcp/module.js";
import { handleExtensionRoutes } from "./Extensions/module.js";
import { createCommandCatalog, handleCommandRoutes } from "./Commands/module.js";
import {
  createMarketplaceStore,
  createCommunityCatalog,
  createThirdPartyCatalog,
  handleMarketplaceRoutes,
} from "./Marketplace/module.js";
import { handleSkillsRoutes } from "./Skills/module.js";
import {
  createScheduler,
  type AutomationRecord,
  type AutomationScheduler,
} from "./Automations/module.js";
import { z } from "zod";

type PermissionMode = "read-only" | "ask" | "auto" | "full";

function isPermissionMode(value: unknown): value is PermissionMode {
  return value === "read-only" || value === "ask" || value === "auto" || value === "full";
}

function isSessionMode(value: unknown): value is "default" | "plan" | "goal" | "learn" {
  return value === "default" || value === "plan" || value === "goal" || value === "learn";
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

let cachedDesktopBrowserHost: { baseUrl: string; token: string } | undefined;

export async function startServer(options: {
  readonly port?: number;
  readonly host?: string;
  readonly askUserTimeoutMs?: number;
  readonly commitMessageGenerator?: typeof generateCommitMessage;
  readonly mcpHomeDirectory?: string;
  readonly builtinSkillsDirectory?: string;
  readonly marketplaceDirectory?: string;
  readonly communityCatalog?: ReturnType<typeof createCommunityCatalog>;
  readonly thirdPartyCatalog?: ReturnType<typeof createThirdPartyCatalog>;
  readonly approvalBroker?: ApprovalBroker;
  readonly mcpClientFactory?: McpClientFactory;
} = {}): Promise<RunningServer> {
  assertBundledToolRuntimes();
  const desktopBrowserHostUrl = process.env.VIBEHARNESS_BROWSER_HOST ?? cachedDesktopBrowserHost?.baseUrl;
  const desktopBrowserHostToken = process.env.VIBEHARNESS_BROWSER_HOST_TOKEN ?? cachedDesktopBrowserHost?.token;
  if (desktopBrowserHostUrl && desktopBrowserHostToken) {
    cachedDesktopBrowserHost = { baseUrl: desktopBrowserHostUrl, token: desktopBrowserHostToken };
    configureDesktopBrowserHost({
      baseUrl: desktopBrowserHostUrl,
      token: desktopBrowserHostToken,
    });
    console.info("Desktop OAuth browser bridge configured.");
  }
  const notifyDesktopSessionExit = () => {
    if (!desktopBrowserHostUrl) return;
    const endpoint = new URL("/computer/command", desktopBrowserHostUrl).toString();
    void fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(desktopBrowserHostToken ? { "x-vibeharness-browser-token": desktopBrowserHostToken } : {}),
      },
      body: JSON.stringify({ op: "session_exit" }),
    }).catch(() => undefined);
  };
  // This token is only for authenticated calls from the Electron host. Remove it
  // before tools or plugin-launched processes can inherit process.env.
  const hostControlToken = process.env.VIBEHARNESS_HOST_TOKEN;
  delete process.env.VIBEHARNESS_HOST_TOKEN;
  const mcpCredentialEnvironment: Record<string, string> = {
    ...readMcpCredentialEnvironment(process.env.VIBEHARNESS_MCP_CREDENTIALS),
    ...(desktopBrowserHostUrl ? { VIBEHARNESS_BROWSER_HOST: desktopBrowserHostUrl } : {}),
    ...(desktopBrowserHostToken ? { VIBEHARNESS_BROWSER_HOST_TOKEN: desktopBrowserHostToken } : {}),
    ...(process.env.VIBEHARNESS_BUN_EXECUTABLE
      ? { VIBEHARNESS_BUN_EXECUTABLE: process.env.VIBEHARNESS_BUN_EXECUTABLE }
      : { VIBEHARNESS_BUN_EXECUTABLE: process.execPath }),
  };
  delete process.env.VIBEHARNESS_MCP_CREDENTIALS;
  const workspaceRoot = resolve(
    process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
  );
  const workspaceId = process.env.VIBEHARNESS_WORKSPACE_ID?.trim() || undefined;
  let workspaceName = process.env.VIBEHARNESS_WORKSPACE_NAME?.trim() || undefined;
  const initialFolders = parseWorkspaceFoldersEnv(
    process.env.VIBEHARNESS_WORKSPACE_FOLDERS,
    workspaceRoot,
  );
  const configRoot = process.env.VIBEHARNESS_CONFIG_DIR
    ?? process.env.XDG_CONFIG_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".config");
  const projectRoot = resolve(
    process.env.VIBEHARNESS_PROJECT_ROOT ?? fileURLToPath(new URL("../../", import.meta.url)),
  );
  const marketplaceDirectory = resolve(
    options.marketplaceDirectory ?? join(projectRoot, "resources", "marketplace"),
  );
  const userExtensionRoot = join(configRoot, "VibeHarness", "extensions");
  const extensionMarkerRoot = join(configRoot, "VibeHarness", "marketplace");
  const learningSettingsPath = join(configRoot, "VibeHarness", "learning.json");
  const memorySettingsPath = join(configRoot, "VibeHarness", "memory.json");
  const memorySettings = await readMemorySettings(memorySettingsPath);
  const learningEnabled = false;
  const approvals = options.approvalBroker ?? new ApprovalBroker();
  const permissionModes = new Map<string, PermissionMode>();
  const permissionBlockedRunEvents = new Map<string, (event: {
    readonly sessionId: string;
    readonly runId: string;
    readonly toolCallId?: string;
    readonly tool: string;
    readonly mode: "read-only";
  }) => void>();
  const askUsers = new AskUserBroker(options.askUserTimeoutMs);
  const eventClients = new Set<ServerResponse>();
  const activeRuns = new ActiveRuns();
  const automationSessions = new Set<string>();
  const mutatingSessions = new Set<string>();
  const titleGenerations = new Map<string, Promise<void>>();
  const broadcast = (event: string, value: unknown): void => {
    for (const client of eventClients) {
      if (client.writableEnded || client.destroyed) {
        eventClients.delete(client);
        continue;
      }
      try {
        sse(client, event, value);
      } catch {
        eventClients.delete(client);
        client.destroy();
      }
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
    folders: initialFolders,
    learningEnabled,
    memorySettings,
    extensionStorageRoot: join(configRoot, "VibeHarness", "plugin-data"),
    extensionStatePath: join(configRoot, "VibeHarness", "extensions-state.json"),
    extensionRoots: [
      { path: userExtensionRoot, source: "user" },
      { path: options.mcpHomeDirectory ?? process.env.VIBEHARNESS_HOME?.trim() ?? homedir(), source: "user", agentMarketplace: true },
      ...initialFolders.map((folder) => ({
        path: join(folder.path, ".vibeharness", "extensions"),
        source: "workspace" as const,
      })),
      ...initialFolders.map((folder) => ({
        path: folder.path, source: "workspace" as const, agentMarketplace: true,
      })),
    ],
    builtinSkillsDirectory: options.builtinSkillsDirectory
      ?? join(marketplaceDirectory, "builtin-skills"),
    watch: process.env.VIBEHARNESS_WATCH === "1",
    approveTool: createHostApprovalHandler({
      broker: approvals,
      workspaceRoot,
      workspaceFolders: () => harness.runtime.get(WorkspaceFolderRegistryToken).list(),
      permissionModeForSession: async (sessionId) => {
        await loadPermissionChain(sessionId);
        return sessionToolPermissionMode(
          sessionId, permissionModes,
          (id) => runtime.get(SubagentRunnerToken).parentSessionId?.(id),
        );
      },
      sessionModeForSession: async (sessionId) => {
        const parentSessionId = runtime.get(SubagentRunnerToken).parentSessionId?.(sessionId);
        const stored = await readPersistentSessionMode(
          runtime.get(SessionDirectoryToken),
          sessionId,
        );
        if (stored !== "default" || !parentSessionId) return stored;
        return await readPersistentSessionMode(runtime.get(SessionDirectoryToken), parentSessionId);
      },
      denyWithoutPromptForSession: (sessionId) => automationSessions.has(sessionId),
    }),
    isFullAccessSession: async (sessionId) => {
      await loadPermissionChain(sessionId);
      const effectiveMode = sessionToolPermissionMode(
        sessionId,
        permissionModes,
        (id) => runtime.get(SubagentRunnerToken).parentSessionId?.(id),
      );
      if (effectiveMode !== "full") return false;
      const parentSessionId = runtime.get(SubagentRunnerToken).parentSessionId?.(sessionId);
      const stored = await readPersistentSessionMode(
        runtime.get(SessionDirectoryToken),
        sessionId,
      );
      const sessionMode = stored !== "default" || !parentSessionId
        ? stored
        : await readPersistentSessionMode(runtime.get(SessionDirectoryToken), parentSessionId);
      return sessionMode !== "plan";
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
  const commandCatalog = createCommandCatalog({
    roots: [
      {
        directory: join(configRoot, "VibeHarness", "commands"),
        boundary: configRoot,
        source: "user",
      },
      {
        directory: join(workspaceRoot, ".vibeharness", "commands"),
        boundary: workspaceRoot,
        source: "workspace",
      },
    ],
    extensions: harness.extensions,
  });
  const defaultHomeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir();
  const mcpHomeDirectory = options.mcpHomeDirectory ?? defaultHomeDirectory;
  const marketplaceSkillsDirectory = join(mcpHomeDirectory, ".vibeharness", "skills");
  const mcpManager = new McpManager(
    runtime.get(ToolCatalogToken),
    options.mcpClientFactory,
    mcpHomeDirectory,
    mcpCredentialEnvironment,
  );
  const marketplace = createMarketplaceStore({
    bundlesDirectory: marketplaceDirectory,
    skillsDirectory: marketplaceSkillsDirectory,
    extensionsDirectory: userExtensionRoot,
    homeDirectory: mcpHomeDirectory,
    markerDirectory: extensionMarkerRoot,
  });
  const communityCatalog = options.communityCatalog ?? createCommunityCatalog();
  const thirdPartyCatalog = options.thirdPartyCatalog ?? createThirdPartyCatalog();
  const reloadAllMcp = async (): Promise<void> => {
    const config = await readMcpConfig({
      homeDirectory: mcpHomeDirectory,
      workspaceRoot,
      workspaceRoots: runtime.get(WorkspaceFolderRegistryToken).list().map((folder) => folder.path),
      pluginRoots: harness.extensions.activePluginPaths(),
    });
    await mcpManager.restart(config.servers);
    broadcast("mcp-changed", { reason: "configuration" });
  };
  const syncedPlugins = await marketplace.syncManagedPlugins().catch(() => []);
  if (syncedPlugins.length > 0) {
    await harness.extensions.discover();
  }
  const initialMcpReady = (async () => {
    try {
      const initialMcpConfig = await readMcpConfig({
        homeDirectory: mcpHomeDirectory,
        workspaceRoot,
        workspaceRoots: runtime.get(WorkspaceFolderRegistryToken).list().map((folder) => folder.path),
        pluginRoots: harness.extensions.activePluginPaths(),
      });
      await mcpManager.start(initialMcpConfig.servers);
    } catch (error) {
      console.warn("Initial MCP startup failed:", error);
    }
  })();
  const fallbackPolicy = runtime.get(ModelFallbackPolicyToken);
  fallbackPolicy.setEnabled?.(false);
  const steeringQueue = runtime.get(SteeringQueueToken);
  const guiDirectory = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../build/gui");
  const getWorkspaceFolders = (): readonly WorkspaceFolderEntry[] =>
    runtime.get(WorkspaceFolderRegistryToken).list();
  const workspaceKey = workspaceId
    ?? createHash("sha256").update(workspaceRoot).digest("hex");
  const sessionPermissions = new SessionPermissionStore(
    join(configRoot, "VibeHarness", "session-permissions", workspaceKey), permissionModes,
  );
  const loadPermissionChain = async (id: string) => {
    const runner = runtime.get(SubagentRunnerToken);
    const visited = new Set<string>();
    let current: string | undefined = id;
    while (current && !visited.has(current)) {
      visited.add(current);
      await sessionPermissions.load(current);
      current = runner.parentSessionId?.(current);
    }
  };
  let automationScheduler: AutomationScheduler;

  const runAutomation = async (
    sessionId: string,
    message: string,
    automation: AutomationRecord,
  ): Promise<void> => {
    await initialMcpReady;
    let status = "completed";
    const controller = new AbortController();
    if (mutatingSessions.has(sessionId) || !activeRuns.register(sessionId, controller)) {
      automationScheduler.handleTurnComplete(sessionId, "error");
      return;
    }
    automationSessions.add(sessionId);
    try {
      await sessionPermissions.set(sessionId, automation.permissionMode);
      if (automation.model) await writePersistentSessionModel(runtime.get(SessionDirectoryToken), sessionId, automation.model);
      await writePersistentSessionTitleIfMissing(
        runtime.get(SessionDirectoryToken),
        sessionId,
        "[Automation] " + automation.title,
      );
      const stream = runtime.run({
        sessionId,
        runId: randomUUID(),
        message,
        ...(automation.model ? { model: automation.model } : {}),
        ...(automation.reasoningEffort ? { reasoningEffort: automation.reasoningEffort } : {}),
        signal: controller.signal,
      });
      for await (const event of stream) {
        if (event.type === "error") status = "error";
        broadcast("agent", event);
      }
    } catch {
      status = "error";
    } finally {
      automationSessions.delete(sessionId);
      if (controller.signal.aborted) status = "aborted";
      activeRuns.finish(sessionId, controller);
      if (activeRuns.size === 0) notifyDesktopSessionExit();
      automationScheduler.handleTurnComplete(sessionId, status);
      broadcast("automation-session-complete", { sessionId, status, automationId: automation.id });
    }
  };

  automationScheduler = createScheduler({
    filePath: () => join(configRoot, "VibeHarness", "automations", `${workspaceKey}.json`),
    openSession: async ({ cwd }: { cwd: string; automation?: AutomationRecord }) => {
      const normalizedCwd = resolve(cwd);
      const matchesFolder = getWorkspaceFolders().some((folder) => resolve(folder.path) === normalizedCwd);
      if (normalizedCwd !== workspaceRoot && !matchesFolder) {
        throw new Error("Automation workspace must match this Agent server workspace.");
      }
      const sessionId = randomUUID();
      await runtime.get(SessionStoreToken).getOrCreate(sessionId);
      return { sessionId };
    },
    deliver: async ({ sessionId, message, automation }: { sessionId: string; message: string; automation: AutomationRecord }) => {
      void runAutomation(sessionId, message, automation);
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
    automationScheduler.handleApprovalStatus(approval.sourceSessionId, approval.approvalId, true);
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
    automationScheduler.handleApprovalStatus(approval.sourceSessionId, approval.approvalId, false);
    broadcast("approval_resolved", {
      approvalId: approval.approvalId,
      approved,
      reason,
    });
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
        request.socket?.setNoDelay(true);
        response.socket?.setNoDelay(true);
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.flushHeaders();
        eventClients.add(response);
        // IncomingMessage "close" fires as soon as the GET request body is
        // complete, which is immediately for this bodyless SSE request. Keep
        // the subscriber registered until the streaming response actually closes.
        response.once("close", () => eventClients.delete(response));
        return;
      }
      if (request.method === "GET" && url.pathname === "/healthz") {
        sendJson(response, 200, { ok: true });
        return;
      }
      const isHostAuthorized = (): boolean => {
        const suppliedToken = request.headers.authorization?.replace(/^Bearer\s+/i, "");
        const expected = hostControlToken ?? "";
        const supplied = suppliedToken ?? "";
        return expected.length > 0 && supplied.length === expected.length
          && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
      };
      if (request.method === "POST" && url.pathname === "/api/workspace/folders") {
        if (!isHostAuthorized()) {
          sendJson(response, 404, { error: "Not found." });
          return;
        }
        const body = await readJson(request);
        const rawFolders = Array.isArray(body.folders) ? body.folders : undefined;
        if (!rawFolders || rawFolders.length === 0) {
          sendJson(response, 400, { error: "At least one workspace folder is required." });
          return;
        }
        const parsedFolders: WorkspaceFolderInput[] = [];
        for (const item of rawFolders) {
          if (typeof item !== "object" || item === null || typeof (item as { path?: unknown }).path !== "string") {
            sendJson(response, 400, { error: "Each folder requires a string path." });
            return;
          }
          const entry = item as { id?: unknown; alias?: unknown; path: string };
          if (!entry.path.trim()) continue;
          parsedFolders.push({
            path: entry.path.trim(),
            ...(typeof entry.id === "string" && entry.id.trim() ? { id: entry.id.trim() } : {}),
            ...(typeof entry.alias === "string" && entry.alias.trim() ? { alias: entry.alias.trim() } : {}),
          });
        }
        if (parsedFolders.length === 0) {
          sendJson(response, 400, { error: "At least one valid workspace folder is required." });
          return;
        }
        if (typeof body.name === "string" && body.name.trim()) {
          workspaceName = body.name.trim();
        }
        const updated = harness.setWorkspaceFolders(parsedFolders);
        harness.extensions.setRoots([
          { path: userExtensionRoot, source: "user" },
          { path: mcpHomeDirectory, source: "user", agentMarketplace: true },
          ...updated.map((folder) => ({ path: join(folder.path, ".vibeharness", "extensions"), source: "workspace" as const })),
          ...updated.map((folder) => ({ path: folder.path, source: "workspace" as const, agentMarketplace: true })),
        ]);
        await harness.extensions.discover();
        await reloadAllMcp();
        workspaceWatcher.setFolders(updated);
        runtimeConfigWatcher.setFolders?.(updated.map((item) => item.path));
        broadcast("workspace-folders-changed", {
          ...(workspaceId ? { id: workspaceId } : {}),
          ...(workspaceName ? { name: workspaceName } : {}),
          folders: updated,
        });
        broadcast("skills-changed", { reason: "folders" });
        sendJson(response, 200, {
          ...(workspaceId ? { id: workspaceId } : {}),
          ...(workspaceName ? { name: workspaceName } : {}),
          folders: updated,
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/mcp/credentials") {
        await initialMcpReady;
        if (!isHostAuthorized()) {
          sendJson(response, 404, { error: "Not found." });
          return;
        }
        const body = await readJson(request);
        if (!body.env || typeof body.env !== "object" || Array.isArray(body.env)) {
          sendJson(response, 400, { error: "An MCP credential map is required." });
          return;
        }
        const credentials = Object.entries(body.env as Record<string, unknown>);
        if (credentials.length === 0 || credentials.some(([name, value]) =>
          !isSafeMcpCredentialName(name)
          || (value !== null && (typeof value !== "string" || !value.trim() || value.length > 10_000)))) {
          sendJson(response, 400, { error: "Unsupported or invalid MCP credentials." });
          return;
        }
        const config = await readMcpConfig({
          homeDirectory: mcpHomeDirectory,
          workspaceRoot,
          workspaceRoots: runtime.get(WorkspaceFolderRegistryToken).list().map((folder) => folder.path),
          pluginRoots: harness.extensions.activePluginPaths(),
        });
        const referencedNames = new Set(Object.values(config.servers).flatMap(mcpEnvironmentNames));
        for (const [name, value] of credentials) {
          // The Electron host updates every live workspace server. Ignore names
          // that this workspace does not use; another workspace may use them.
          if (!referencedNames.has(name)) continue;
          if (value === null) delete mcpCredentialEnvironment[name];
          else mcpCredentialEnvironment[name] = (value as string).trim();
        }
        await mcpManager.restart(config.servers);
        sendJson(response, 200, { servers: mcpManager.statuses(), errors: config.errors });
        return;
      }
      if (url.pathname === "/api/background/jobs" && request.method === "GET") {
        const sessionId = url.searchParams.get("sessionId");
        if (!sessionId) { sendJson(response, 400, { error: "Session ID required." }); return; }
        sendJson(response, 200, { jobs: runtime.get(BackgroundJobsToken).list(sessionId) });
        return;
      }
      if (url.pathname === "/api/background/jobs" && request.method === "POST") {
        const body = await readJson(request);
        if (typeof body.sessionId !== "string" || typeof body.id !== "string"
          || !["detach", "cancel", "status"].includes(String(body.action))) {
          sendJson(response, 400, { error: "Invalid background job request." }); return;
        }
        if (body.action === "detach") {
          sendJson(response, 200, { ok: runtime.get(BackgroundJobsToken).detach(body.sessionId, body.id) }); return;
        }
        try {
          sendJson(response, 200, await runtime.get(BackgroundJobsToken).operate(body.sessionId, body.id, body.action as "cancel" | "status"));
        } catch {
          sendJson(response, 404, { error: "Background job not found." });
        }
        return;
      }
      const handledByWorkspace = await handleWorkspaceRoutes({
        request,
        method: request.method,
        pathname: url.pathname,
        searchParams: url.searchParams,
        response,
        workspaceRoot,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(workspaceName !== undefined ? { workspaceName } : {}),
        workspaceFolders: getWorkspaceFolders,
        displayedWorkspacePath: process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
      });
      if (handledByWorkspace) return;
      const handledByGit = await handleGitRoutes({
        request,
        response,
        pathname: url.pathname,
        searchParams: url.searchParams,
        workspaceRoot,
        workspaceFolders: getWorkspaceFolders,
        getModelProvider: () => runtime.get(ModelProviderToken),
        readSessionModel: (sessionId) => readPersistentSessionModel(
          runtime.get(SessionDirectoryToken),
          sessionId,
        ),
        ...(options.commitMessageGenerator === undefined
          ? {}
          : { commitMessageGenerator: options.commitMessageGenerator }),
      });
      if (handledByGit) {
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
        response.writeHead(200, { "content-type": guiAssetMimeType(assetPath), "cache-control": "public, max-age=31536000, immutable" });
        response.end(body);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/models") {
        const models = await runtime.get(ModelProviderToken).listModels();
        sendJson(response, 200, { models });
        return;
      }
      if (await handleLearningRoutes({
        request,
        response,
        pathname: url.pathname,
        runtime,
        settingsPath: learningSettingsPath,
        onSkillsChanged: () => broadcast("skills-changed", { reason: "learning" }),
      })) return;
      if (await handleMemorySettingsRoutes({
        request,
        response,
        pathname: url.pathname,
        runtime,
        settingsPath: memorySettingsPath,
      })) return;
      if (await handleMemoryActivityRoutes({
        request,
        response,
        pathname: url.pathname,
        runtime,
      })) return;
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
      if (await handleExtensionRoutes({
        method: request.method,
        pathname: url.pathname,
        request,
        response,
        host: harness.extensions,
        extensionRoot: userExtensionRoot,
        markerRoot: extensionMarkerRoot,
        onPluginsChanged: async () => {
          await reloadAllMcp();
          broadcast("skills-changed", { reason: "plugins" });
          broadcast("commands-changed", { reason: "plugins" });
        },
      })) return;
      if (await handleCommandRoutes({
        method: request.method,
        pathname: url.pathname,
        response,
        catalog: commandCatalog,
      })) return;
      if (handleToolCatalogRoutes({
        method: request.method,
        pathname: url.pathname,
        response,
        runtime,
      })) return;
      const handledByWorkflow = await handleWorkflowRoutes({
        method: request.method,
        pathname: url.pathname,
        searchParams: url.searchParams,
        request,
        response,
        workspaceRoot,
        runtime,
      });
      if (handledByWorkflow) return;
      if (request.method === "GET" && url.pathname === "/api/automations") {
        sendJson(response, 200, { automations: automationScheduler.list() });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/automations") {
        const body = await readJson(request);
        const existing = typeof body.id === "string"
          ? automationScheduler.list().find((item) => item.id === body.id)
          : undefined;
        if (body.permissionMode !== undefined
          && !["read-only", "ask", "auto", "full"].includes(String(body.permissionMode))) {
          sendJson(response, 400, { error: "Invalid automation permission mode." });
          return;
        }
        if (body.permissionMode === "full"
          && body.fullAccessConfirmed !== true
          && existing?.permissionMode !== "full") {
          sendJson(response, 403, { error: "Full Access must be confirmed in the desktop warning dialog before saving this automation." });
          return;
        }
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
      if (await handleProviderRoutes({ request, response, pathname: url.pathname })) {
        return;
      }
      if (url.pathname.startsWith("/api/mcp") && request.method !== "GET") {
        await initialMcpReady;
      }
      if (await handleMcpRoutes({
        request,
        response,
        pathname: url.pathname,
        manager: mcpManager,
        homeDirectory: mcpHomeDirectory,
        workspaceRoot,
        markerDirectory: extensionMarkerRoot,
        pluginRoots: () => harness.extensions.activePluginPaths(),
        workspaceRoots: () => runtime.get(WorkspaceFolderRegistryToken).list().map((folder) => folder.path),
      })) return;
      if (await handleMarketplaceRoutes({
        request,
        response,
        pathname: url.pathname,
        searchParams: url.searchParams,
        store: marketplace,
        community: communityCatalog,
        thirdParty: thirdPartyCatalog,
        mcpManager,
        extensions: harness.extensions,
        onPluginsChanged: async () => {
          await reloadAllMcp();
          broadcast("skills-changed", { reason: "plugins" });
          broadcast("commands-changed", { reason: "plugins" });
        },
        onSkillsChanged: () => broadcast("skills-changed", { reason: "marketplace" }),
        homeDirectory: mcpHomeDirectory,
        skillsDirectory: marketplaceSkillsDirectory,
        markerDirectory: extensionMarkerRoot,
        workspaceRoot,
      })) return;
      if (await handleSkillsRoutes({
        request,
        response,
        pathname: url.pathname,
        searchParams: url.searchParams,
        workspaceRoot,
        workspaceFolders: getWorkspaceFolders,
        homeDirectory: mcpHomeDirectory,
        builtinSkillsDirectory: harness.builtinSkillsDirectory,
        discover: (workspace, home, builtin) =>
          listSkills(workspace, home, builtin, harness.extensions.activePluginPaths()),
      })) return;
      const handledBySessionReads = await handleSessionReadRoutes({
        method: request.method,
        pathname: url.pathname,
        searchParams: url.searchParams,
        response,
        runtime,
        workspaceRoot,
        workspaceFolders: getWorkspaceFolders,
        activeRuns,
        mutatingSessions,
        broadcast,
      });
      if (handledBySessionReads) return;
      const handledBySessionMutation = await handleSessionMutationRoutes({
        method: request.method,
        pathname: url.pathname,
        request,
        response,
        runtime,
        activeRuns,
        mutatingSessions,
      });
      if (handledBySessionMutation) return;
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
      if (request.method === "POST" && url.pathname === "/api/runs/abort") {
        let body: { reason?: unknown } = {};
        try {
          body = await readJson(request) as { reason?: unknown };
        } catch {
          body = {};
        }
        const reason = typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim()
          : "Run cancelled by user.";
        activeRuns.abortAll(reason);
        notifyDesktopSessionExit();
        sendJson(response, 202, { aborted: true });
        return;
      }
      if (request.method === "POST" && abortMatch) {
        const sessionId = decodeURIComponent(abortMatch[1]!);
        notifyDesktopSessionExit();
        const aborted = activeRuns.abort(sessionId, "Run cancelled by the user.");
        if (!aborted) {
          sendJson(response, 200, { aborted: false });
          return;
        }
        sendJson(response, 202, { aborted: true });
        return;
      }
      const childPermissionMatch = /^\/api\/sessions\/([^/]+)\/child-permission$/.exec(url.pathname);
      if (request.method === "GET" && childPermissionMatch) {
        const sessionId = decodeURIComponent(childPermissionMatch[1]!);
        const runner = runtime.get(SubagentRunnerToken);
        if (!runner.isChildSession?.(sessionId)) {
          sendJson(response, 404, { error: "Child session not found." });
          return;
        }
        const parent = runner.parentSessionId?.(sessionId);
        await loadPermissionChain(sessionId);
        sendJson(response, 200, {
          permissionMode: permissionModes.get(sessionId) ?? "inherit",
          inheritedPermissionMode: parent
            ? sessionToolPermissionMode(parent, permissionModes, (id) => runner.parentSessionId?.(id))
            : "ask",
        });
        return;
      }
      if (request.method === "PUT" && childPermissionMatch) {
        const sessionId = decodeURIComponent(childPermissionMatch[1]!);
        const body = await readJson(request);
        if (body.permissionMode !== "inherit" && !isPermissionMode(body.permissionMode)) {
          sendJson(response, 400, { error: "Invalid permission mode." });
          return;
        }
        if (!runtime.get(SubagentRunnerToken).isChildSession?.(sessionId)) {
          sendJson(response, 404, { error: "Child session not found." });
          return;
        }
        const applied = activeRuns.has(sessionId);
        if (body.permissionMode === "inherit") await sessionPermissions.set(sessionId, "inherit");
        else if (isPermissionMode(body.permissionMode)) await sessionPermissions.set(sessionId, body.permissionMode);
        sendJson(response, 200, { applied });
        return;
      }
      const parentPermissionMatch = /^\/api\/sessions\/([^/]+)\/permission$/.exec(url.pathname);
      if (request.method === "PUT" && parentPermissionMatch) {
        const sessionId = decodeURIComponent(parentPermissionMatch[1]!);
        const body = await readJson(request);
        if (!isPermissionMode(body.permissionMode)) {
          sendJson(response, 400, { error: "Invalid permission mode." });
          return;
        }
        if (runtime.get(SubagentRunnerToken).isChildSession?.(sessionId)
          || !await runtime.get(SessionStoreToken).get(sessionId)) {
          sendJson(response, 404, { error: "Parent session not found." });
          return;
        }
        await sessionPermissions.set(sessionId, body.permissionMode);
        sendJson(response, 200, { applied: true });
        return;
      }
      const subagentForkMatch =
        /^\/api\/sessions\/([^/]+)\/subagent-fork$/.exec(url.pathname);
      if (request.method === "POST" && subagentForkMatch) {
        const parentSessionId = decodeURIComponent(subagentForkMatch[1]!);
        let body: Record<string, unknown> = {};
        try {
          body = await readJson(request);
        } catch {
          body = {};
        }
        const parentSession = await runtime.get(SessionStoreToken).get(parentSessionId);
        if (!parentSession) {
          sendJson(response, 404, { error: "Parent session not found." });
          return;
        }
        const runner = runtime.get(SubagentRunnerToken);
        if (!runner.forkChildSession) {
          sendJson(response, 501, { error: "This Agent runtime does not support child forking." });
          return;
        }
        const roleName = typeof body.roleName === "string" && body.roleName.trim()
          ? body.roleName.trim().slice(0, 80)
          : undefined;
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const forked = await runner.forkChildSession({
          parentSessionId,
          roleId: "sidechat",
          ...(roleName === undefined ? {} : { roleName }),
        });
        await loadPermissionChain(forked.sessionId);
        await sessionPermissions.set(forked.sessionId, "inherit");
        const inheritedPermissionMode = sessionToolPermissionMode(
          parentSessionId,
          permissionModes,
          (id) => runner.parentSessionId?.(id),
        );
        const childSession = await runtime.get(SessionStoreToken).getOrCreate(forked.sessionId);
        const metadata = await readPersistentSessionMetadataBundle(sessionsDirectory, forked.sessionId);
        const visibleMessages = childSession.messages.filter((message) => !isSessionModeContextNote(message));
        sendJson(response, 201, {
          session: {
            ...childSession,
            messages: visibleMessages,
            totalMessageCount: visibleMessages.length,
            hasMoreBefore: false,
            title: metadata.title,
            model: metadata.model,
            mode: metadata.mode,
            goal: metadata.goal,
            traceId: metadata.traceId,
            turns: [],
            compactions: [],
            queuedPrompts: [],
          },
          inheritedPermissionMode,
        });
        return;
      }
      const subagentContinueMatch =
        /^\/api\/sessions\/([^/]+)\/subagent-continue$/.exec(url.pathname);
      if (request.method === "POST" && subagentContinueMatch) {
        await initialMcpReady;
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
        const requestedModel = typeof body.model === "string" ? body.model.trim() : undefined;
        if (requestedModel !== undefined && (!requestedModel || requestedModel.length > 300)) {
          sendJson(response, 400, { error: "A model id between 1 and 300 characters is required." });
          return;
        }
        if (body.reasoningEffort !== undefined
          && (typeof body.reasoningEffort !== "string" || body.reasoningEffort.length > 50)) {
          sendJson(response, 400, { error: "Reasoning effort must be text up to 50 characters." });
          return;
        }
        if (body.permissionMode !== undefined && body.permissionMode !== "inherit" && !isPermissionMode(body.permissionMode)) {
          sendJson(response, 400, { error: "Invalid permission mode." });
          return;
        }
        if (body.sessionMode !== undefined && !isSessionMode(body.sessionMode)) {
          sendJson(response, 400, { error: "Invalid session mode." });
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
        let continuationMessage: string;
        try {
          continuationMessage = await commandCatalog.resolve(body.message.trim()) ?? body.message.trim();
        } catch (error) {
          sendJson(response, 422, {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }

        const runId = randomUUID();
        const controller = new AbortController();
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        mutatingSessions.add(sessionId);
        let sessionMode: "default" | "plan" | "goal" | "learn";
        try {
          if (body.sessionMode !== undefined) {
            await writePersistentSessionMode(sessionsDirectory, sessionId, body.sessionMode);
          }
          sessionMode = body.sessionMode
            ?? await readPersistentSessionMode(sessionsDirectory, sessionId);
          await loadPermissionChain(sessionId);
          await sessionPermissions.set(sessionId, isPermissionMode(body.permissionMode) ? body.permissionMode : "inherit");
          await appendTurnStarted(sessionsDirectory, sessionId, { runId, mode: sessionMode });
        } catch (error) {
          mutatingSessions.delete(sessionId);
          sendJson(response, 500, {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }

        steeringQueue.begin(sessionId);
        response.once("close", () => {
          if (!response.writableEnded) controller.abort(new DOMException("Client disconnected.", "AbortError"));
        });
        let turnStatus: "completed" | "aborted" | "error" = "completed";
        let turnError: string | undefined;
        try {
          const ownModel = requestedModel === undefined
            ? await readPersistentSessionModel(sessionsDirectory, sessionId)
            : requestedModel;
          const parentId = runner.parentSessionId?.(sessionId);
          const effectiveModel = ownModel
            ?? (parentId ? await readPersistentSessionModel(sessionsDirectory, parentId) : undefined);
          const result = await runner.continueSession(
            sessionId,
            continuationMessage,
            {
              runId,
              signal: controller.signal,
              ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
              ...(typeof body.reasoningEffort === "string" ? { reasoningEffort: body.reasoningEffort } : {}),
              sessionMode,
            },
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
            mutatingSessions.delete(sessionId);
          }
        }
        return;
      }
      const runMatch = /^\/api\/sessions\/([^/]+)\/run$/.exec(url.pathname);
      if (request.method === "POST" && runMatch) {
        await initialMcpReady;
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
        const body = await readJson(request, MAX_RUN_REQUEST_BYTES);
        let images: ReturnType<typeof parseRunImages>;
        try {
          images = parseRunImages(body.images);
        } catch (error) {
          sendJson(response, 400, {
            error: error instanceof Error ? error.message : "Invalid image attachments.",
          });
          return;
        }
        if (typeof body.message !== "string" || (!body.message.trim() && !images?.length)) {
          sendJson(response, 400, { error: "A non-empty message or image is required." });
          return;
        }
        const requestedModel = typeof body.model === "string" ? body.model.trim() : undefined;
        if (requestedModel !== undefined && (!requestedModel || requestedModel.length > 300)) {
          sendJson(response, 400, { error: "A model id between 1 and 300 characters is required." });
          return;
        }
        if (body.permissionMode !== undefined && !isPermissionMode(body.permissionMode)) {
          sendJson(response, 400, { error: "Invalid permission mode." });
          return;
        }
        if (body.reasoningEffort !== undefined
          && (typeof body.reasoningEffort !== "string" || body.reasoningEffort.length > 50)) {
          sendJson(response, 400, { error: "Reasoning effort must be text up to 50 characters." });
          return;
        }
        if (body.sessionMode !== undefined && !isSessionMode(body.sessionMode)) {
          sendJson(response, 400, { error: "Invalid session mode." });
          return;
        }
        if (body.planHandoff !== undefined && (body.planHandoff !== true || body.sessionMode !== "default")) {
          sendJson(response, 400, { error: "Plan handoff requires default mode." });
          return;
        }
        const folderRegistry = runtime.get(WorkspaceFolderRegistryToken);
        const selectedFolder = typeof body.folderId === "string"
          ? folderRegistry.list().find((folder) => folder.id === body.folderId)
          : undefined;
        if (body.folderId !== undefined && !selectedFolder) {
          sendJson(response, 400, { error: "Unknown workspace folder." });
          return;
        }
        const permissionMode = body.permissionMode ?? "ask";
        if (activeRuns.has(sessionId)) {
          sendJson(response, 409, { error: "This session already has an active run." });
          return;
        }
        if (mutatingSessions.has(sessionId)) {
          sendJson(response, 409, { error: "This session is being changed." });
          return;
        }
        const sessionsDirectory = runtime.get(SessionDirectoryToken);
        const requestedSessionMode = body.sessionMode as "default" | "plan" | "goal" | "learn" | undefined;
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
        let message = body.message.trim();
        let selectedModel: string | undefined;
        let sessionMode: "default" | "plan" | "goal" | "learn";
        try {
          try {
            message = await commandCatalog.resolve(message) ?? message;
          } catch (error) {
            sendJson(response, 422, {
              error: error instanceof Error ? error.message : String(error),
            });
            return;
          }
          sessionMode = requestedSessionMode
            ?? await readPersistentSessionMode(sessionsDirectory, sessionId);
          if (sessionMode === "goal" && !await readPersistentSessionGoal(sessionsDirectory, sessionId)) {
            const objective = body.message.trim();
            if (!objective || objective.length > 4_000) {
              sendJson(response, 400, {
                error: "Goal mode requires a text objective between 1 and 4,000 characters.",
              });
              return;
            }
            // API callers may enter Goal mode and send the first task in one request.
            // Persist it before the runtime exposes update_goal or attempts continuation.
            await writePersistentSessionGoal(sessionsDirectory, sessionId, {
              objective,
              status: "active",
              updatedAt: new Date().toISOString(),
            });
          }
          if (requestedModel) {
            await writePersistentSessionModel(sessionsDirectory, sessionId, requestedModel);
          }
          if (requestedSessionMode) {
            await writePersistentSessionMode(sessionsDirectory, sessionId, requestedSessionMode);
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
        try {
          await sessionPermissions.set(sessionId, permissionMode);
        } catch (error) {
          activeRuns.finish(sessionId, controller);
          if (activeRuns.size === 0) notifyDesktopSessionExit();
          steeringQueue.finish(sessionId);
          throw error;
        }
        response.once("close", () => {
          if (!response.writableEnded) controller.abort(new DOMException("Client disconnected.", "AbortError"));
        });
        request.socket?.setNoDelay(true);
        response.socket?.setNoDelay(true);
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
        let segmentRunId = runId;
        let segmentMessage = message;
        let segmentMessageRole: "user" | "developer" = body.planHandoff === true ? "developer" : "user";
        let segmentIndex = 0;
        let stalledGoalSegments = 0;
        let goalProviderRecoveries = 0;
        const goalWorkFingerprints = new Set<string>();
        const seenGoalEvidence = new Set<string>();
        let lastGoal: PersistentSessionGoal | undefined;
        let finalCache: unknown = null;
        let finalUsage = {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
        let terminalSent = false;
        let lastBroadcastUsageCalls = -1;
        const emitSessionUsageSnapshot = async (
          options: { readonly force?: boolean } = {},
        ): Promise<void> => {
          if (response.writableEnded) return;
          try {
            const currentSession = await runtime.get(SessionStoreToken).get(sessionId);
            const provider = runtime.has(ModelProviderToken)
              ? runtime.get(ModelProviderToken)
              : undefined;
            const providerReplayIdentity = provider
              ? await Promise.resolve(provider.getCompactionReplayIdentity?.(selectedModel)).catch(() => undefined)
              : undefined;
            const sessionUsage = await summarizePersistentSessionUsage(
              sessionsDirectory,
              sessionId,
              {
                ...(currentSession === undefined ? {} : { messages: currentSession.messages }),
                ...(selectedModel === undefined ? {} : { selectedModel }),
                ...(provider === undefined ? {} : { providerId: provider.id }),
                ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
              },
            );
            if (!response.writableEnded && (options.force || sessionUsage.calls !== lastBroadcastUsageCalls)) {
              lastBroadcastUsageCalls = sessionUsage.calls;
              sse(response, "agent", {
                type: "session_usage",
                sessionId,
                runId: segmentRunId,
                ...(selectedModel === undefined ? {} : { model: selectedModel }),
                usage: sessionUsage,
              });
            }
          } catch {
            // Live usage snapshots are best-effort and must not interrupt the turn stream.
          }
        };
        const emitLiveUsageSnapshot = async (): Promise<void> => {
          if (response.writableEnded) return;
          const durationMs = Date.now() - startedAt;
          const timeToFirstTokenMs = firstTokenAt === undefined
            ? null
            : firstTokenAt - startedAt;
          await emitSessionUsageSnapshot();
          if (!response.writableEnded) {
            const segmentUsage = runtime.usage(segmentRunId);
            const liveUsage = {
              inputTokens: finalUsage.inputTokens + segmentUsage.inputTokens,
              outputTokens: finalUsage.outputTokens + segmentUsage.outputTokens,
              cacheReadTokens: finalUsage.cacheReadTokens + (segmentUsage.cacheReadTokens ?? 0),
              cacheWriteTokens: finalUsage.cacheWriteTokens + (segmentUsage.cacheWriteTokens ?? 0),
            };
            const liveCache = runtime.get(CacheDiagnosticsToken).getRun(segmentRunId) ?? finalCache;
            sse(response, "agent", {
              type: "run_metrics",
              runId: segmentRunId,
              usage: liveUsage,
              cache: liveCache,
              durationMs,
              timeToFirstTokenMs,
            });
          }
        };
        try {
          const queuedPromptBaseline = queuedPromptId
            ? (await runtime.get(SessionStoreToken).get(sessionId))?.messages.length ?? 0
            : 0;
          const queuedPromptRole = segmentMessageRole;
          if (sessionMode === "goal") {
            lastGoal = await readPersistentSessionGoal(sessionsDirectory, sessionId);
            for (const evidence of lastGoal?.evidence ?? []) seenGoalEvidence.add(evidence);
          }
          while (!response.writableEnded && !controller.signal.aborted) {
            await appendTurnStarted(sessionsDirectory, sessionId, {
              runId: segmentRunId,
              mode: sessionMode,
              ...(selectedModel === undefined ? {} : { model: selectedModel }),
            });
            let userSteerDelivered = false;
            let hasNewGoalWork = false;
            let segmentStatus: "completed" | "aborted" | "error" = "completed";
            let segmentError: string | undefined;
            let deferredGoalError: Error | undefined;
            permissionBlockedRunEvents.set(segmentRunId, (event) => {
              if (!response.writableEnded) {
                sse(response, "agent", { type: "permission_blocked", ...event });
              }
            });
            try {
              for await (const event of withWorkspaceFolder(selectedFolder?.id, runtime.run({
                sessionId,
                runId: segmentRunId,
                message: segmentMessage,
                messageRole: segmentMessageRole,
                ...(segmentIndex === 0 && images?.length ? { images } : {}),
                ...(selectedModel === undefined ? {} : { model: selectedModel }),
                ...(typeof body.reasoningEffort === "string"
                  ? { reasoningEffort: body.reasoningEffort }
                  : {}),
                sessionMode,
                signal: controller.signal,
              }))) {
                if (queuedPromptId && !recoveredPromptDelivered && segmentIndex === 0) {
                  const stored = await runtime.get(SessionStoreToken).get(sessionId);
                  if (isQueuedPromptRecorded(stored?.messages ?? [], queuedPromptBaseline, queuedPromptRole, message)) {
                    await settleQueuedPrompt(sessionsDirectory, sessionId, {
                      id: queuedPromptId,
                      outcome: "delivered",
                    });
                    recoveredPromptDelivered = true;
                  }
                }
                if (response.writableEnded) break;
                if (event.type === "error") {
                  segmentStatus = "error";
                  segmentError = event.error.message;
                  if (sessionMode === "goal") {
                    deferredGoalError = event.error;
                    break;
                  }
                }
                if (event.type === "steer_delivered") userSteerDelivered = true;
                if (sessionMode === "goal" && event.type === "tool_result" && !event.isError
                  && !["update_goal", "update_plan", "admit"].includes(event.tool)) {
                  const fingerprint = goalWorkFingerprint(event.tool, event.input, event.result);
                  if (!goalWorkFingerprints.has(fingerprint)) {
                    hasNewGoalWork = true;
                    goalWorkFingerprints.add(fingerprint);
                    if (goalWorkFingerprints.size > 512) {
                      const oldest = goalWorkFingerprints.values().next().value;
                      if (oldest !== undefined) goalWorkFingerprints.delete(oldest);
                    }
                  }
                }
                if ((event.type === "text_delta"
                  || event.type === "reasoning_delta"
                  || event.type === "tool_call_progress")
                  && firstTokenAt === undefined) {
                  firstTokenAt = Date.now();
                }
                if (event.type === "done" && sessionMode === "goal") continue;
                if (event.type === "usage_estimate") {
                  sse(response, "agent", {
                    ...event,
                    durationMs: Date.now() - startedAt,
                    timeToFirstTokenMs: firstTokenAt === undefined
                      ? null
                      : firstTokenAt - startedAt,
                  });
                  continue;
                }
                sse(response, "agent", event);
                if (event.type === "usage") {
                  await emitLiveUsageSnapshot();
                }
                if (event.type === "compaction_completed" && event.status === "completed") {
                  await emitSessionUsageSnapshot({ force: true });
                }
                if (event.type === "done" || event.type === "error") {
                  terminalSent = true;
                }
                if (event.type === "error") break;
              }
            } catch (error) {
              segmentStatus = controller.signal.aborted ? "aborted" : "error";
              segmentError = error instanceof Error ? error.message : String(error);
              throw error;
            } finally {
              if (controller.signal.aborted) segmentStatus = "aborted";
              const usage = runtime.usage(segmentRunId);
              finalUsage = {
                inputTokens: finalUsage.inputTokens + usage.inputTokens,
                outputTokens: finalUsage.outputTokens + usage.outputTokens,
                cacheReadTokens: finalUsage.cacheReadTokens + (usage.cacheReadTokens ?? 0),
                cacheWriteTokens: finalUsage.cacheWriteTokens + (usage.cacheWriteTokens ?? 0),
              };
              finalCache = runtime.get(CacheDiagnosticsToken).getRun(segmentRunId) ?? finalCache;
              try {
                const store = runtime.get(SessionStoreToken) as { flush?(id: string): Promise<void> };
                await store.flush?.(sessionId);
                await appendTurnEnded(sessionsDirectory, sessionId, {
                  runId: segmentRunId,
                  status: segmentStatus,
                  ...(segmentError === undefined ? {} : { error: segmentError }),
                });
              } catch (error) {
                if (!response.writableEnded) {
                  sse(response, "turn_journal_error", {
                    message: error instanceof Error ? error.message : String(error),
                  });
                }
              }
              permissionBlockedRunEvents.delete(segmentRunId);
            }
            if (deferredGoalError && !controller.signal.aborted && !response.writableEnded) {
              const currentGoal = await readPersistentSessionGoal(sessionsDirectory, sessionId);
              const queued = await readQueuedPrompts(sessionsDirectory, sessionId);
              const delay = currentGoal?.objective === lastGoal?.objective && !userSteerDelivered
                ? goalProviderRecoveryDelay(deferredGoalError, currentGoal, goalProviderRecoveries, queued.length > 0)
                : undefined;
              if (delay !== undefined) {
                sse(response, "agent", {
                  type: "goal_recovering",
                  runId: segmentRunId,
                  attempt: goalProviderRecoveries + 1,
                  delayMs: delay,
                });
                try {
                  await waitForTimeout(delay, undefined, { signal: controller.signal });
                } catch (error) {
                  if (!controller.signal.aborted) throw error;
                }
                if (controller.signal.aborted || response.writableEnded) break;
                const resumedGoal = await readPersistentSessionGoal(sessionsDirectory, sessionId);
                const resumedQueue = await readQueuedPrompts(sessionsDirectory, sessionId);
                if (resumedGoal?.status === "active" && resumedGoal.objective === currentGoal?.objective && !resumedQueue.length) {
                  goalProviderRecoveries += 1;
                  segmentIndex += 1;
                  segmentRunId = randomUUID();
                  segmentMessageRole = "developer";
                  segmentMessage = `${goalContinuationMessage(resumedGoal, stalledGoalSegments)}\n\nThe previous model stream was interrupted. Inspect the recorded session and workspace before taking action. Do not repeat completed side effects.`;
                  lastGoal = resumedGoal;
                  for (const evidence of resumedGoal.evidence ?? []) seenGoalEvidence.add(evidence);
                  sse(response, "agent", { type: "goal_continuation", runId: segmentRunId, segment: segmentIndex + 1, progress: resumedGoal.progress ?? "" });
                  continue;
                }
              }
              sse(response, "agent", { type: "error", runId: segmentRunId, error: deferredGoalError });
              terminalSent = true;
              break;
            }
            if (segmentStatus !== "completed" || sessionMode !== "goal") {
              break;
            }
            goalProviderRecoveries = 0;
            const nextGoal = await readPersistentSessionGoal(sessionsDirectory, sessionId);
            const queuedPrompts = await readQueuedPrompts(sessionsDirectory, sessionId);
            const userPromptQueued = queuedPrompts.length > 0 || userSteerDelivered;
            const continuation = decideGoalContinuation(lastGoal, nextGoal, userPromptQueued, stalledGoalSegments, hasNewGoalWork, seenGoalEvidence);
            for (const evidence of nextGoal?.evidence ?? []) seenGoalEvidence.add(evidence);
            stalledGoalSegments = continuation.stalledSegments;
            if (continuation.action !== "continue") {
              if (continuation.action === "pause" && !mutatingSessions.has(sessionId)) {
                mutatingSessions.add(sessionId);
                try {
                  await updateActivePersistentSessionGoal(sessionsDirectory, sessionId, (current) => {
                    if (controller.signal.aborted || current.objective !== nextGoal?.objective) return undefined;
                    return {
                      ...current,
                      status: "paused",
                      updatedAt: new Date().toISOString(),
                      stopReason: "Automatic continuation paused after repeated turns without recorded progress. Resume to retry.",
                    };
                  });
                } finally {
                  mutatingSessions.delete(sessionId);
                }
              }
              const stopReason = userPromptQueued
                ? "queued_prompt"
                : nextGoal?.status === "complete"
                  ? "goal_complete"
                  : nextGoal?.status === "blocked"
                    ? "goal_blocked"
                    : nextGoal?.status === "paused"
                      ? "goal_paused"
                      : "no_progress";
              sse(response, "agent", {
                type: "goal_stopped",
                runId: segmentRunId,
                reason: stopReason,
                ...(nextGoal?.progress ? { progress: nextGoal.progress } : {}),
              });
              if (terminalSent) {
                // The segment's done was held back until the durable goal was evaluated.
                sse(response, "agent", { type: "done", runId: segmentRunId });
                terminalSent = true;
              }
              break;
            }
            if (!nextGoal) break;
            lastGoal = nextGoal;
            segmentIndex += 1;
            segmentRunId = randomUUID();
            segmentMessageRole = "developer";
            segmentMessage = goalContinuationMessage(nextGoal, stalledGoalSegments);
            terminalSent = false;
            sse(response, "agent", {
              type: "goal_continuation",
              runId: segmentRunId,
              segment: segmentIndex + 1,
              progress: nextGoal.progress ?? "",
            });
          }
          if (!response.writableEnded) {
            if (!terminalSent) {
              if (controller.signal.aborted) {
                const reason = controller.signal.reason;
                sse(response, "agent", {
                  type: "error", runId: segmentRunId,
                  error: { name: "AbortError", message: reason instanceof Error ? reason.message : "Run cancelled." },
                });
              } else {
                sse(response, "agent", { type: "done", runId: segmentRunId });
              }
            }
            await emitSessionUsageSnapshot({ force: true });
            sse(response, "agent", {
              type: "run_metrics",
              runId: segmentRunId,
              usage: finalUsage,
              cache: finalCache,
              durationMs: Date.now() - startedAt,
              timeToFirstTokenMs: firstTokenAt === undefined
                ? null
                : firstTokenAt - startedAt,
            });
          }
        } catch (error) {
          throw error;
        } finally {
          steeringQueue.finish(sessionId);
          activeRuns.finish(sessionId, controller);
          if (activeRuns.size === 0) notifyDesktopSessionExit();
          if (!response.writableEnded) response.end();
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
      if (url.pathname === "/api/approvals/pending" && request.method === "GET") {
        sendJson(response, 200, { approvals: approvals.listPending() });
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
      if (await handleOpenAIRoutes({
        request,
        response,
        pathname: url.pathname,
        provider: harness.openAI,
      })) return;
      if (await handleAnthropicRoutes({
        request,
        response,
        pathname: url.pathname,
        provider: harness.anthropic,
      })) return;
      if (await handleGoogleRoutes({
        request,
        response,
        pathname: url.pathname,
        provider: harness.google,
      })) return;
      if (await handleDeepSeekRoutes({
        request,
        response,
        pathname: url.pathname,
        provider: harness.deepSeek,
      })) return;
      if (await handlePromptRoutes({
        request,
        response,
        provider: runtime.get(ModelProviderToken),
      })) return;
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
    await mcpManager.dispose();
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
  let workspaceChangeTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingWorkspaceChange: {
    root: string;
    folderIds: Set<string>;
    paths: Set<string>;
    prefixedPaths: Set<string>;
    git: boolean;
    degraded: boolean;
  } | undefined;
  const workspaceWatcher = createMultiFolderWorkspaceWatcher({
    folders: getWorkspaceFolders(),
    onChange: (change) => {
      if (!pendingWorkspaceChange) {
        pendingWorkspaceChange = {
          root: change.root,
          folderIds: new Set([change.folderId]),
          paths: new Set(change.paths),
          prefixedPaths: new Set(change.prefixedPaths),
          git: change.git,
          degraded: change.degraded,
        };
      } else {
        pendingWorkspaceChange.folderIds.add(change.folderId);
        for (const changedPath of change.paths) pendingWorkspaceChange.paths.add(changedPath);
        for (const prefixed of change.prefixedPaths) pendingWorkspaceChange.prefixedPaths.add(prefixed);
        pendingWorkspaceChange.git = pendingWorkspaceChange.git || change.git;
        pendingWorkspaceChange.degraded = pendingWorkspaceChange.degraded || change.degraded;
      }
      if (workspaceChangeTimer) return;
      workspaceChangeTimer = setTimeout(() => {
        workspaceChangeTimer = undefined;
        const flushed = pendingWorkspaceChange;
        pendingWorkspaceChange = undefined;
        if (!flushed) return;
        broadcast("workspace-changed", {
          root: flushed.root,
          folderIds: [...flushed.folderIds],
          paths: [...flushed.paths],
          prefixedPaths: [...flushed.prefixedPaths],
          git: flushed.git,
          degraded: flushed.degraded,
        });
      }, 300);
    },
  });
  const runtimeConfigWatcher = createRuntimeConfigWatcher({
    workspaceRoot,
    folders: getWorkspaceFolders().map((item) => item.path),
    homeDirectory: mcpHomeDirectory,
    configDirectory: configRoot,
    userExtensionRoot,
    pluginDirectories: () => harness.extensions.list().extensions.map((extension) => extension.path),
    onMcpChange: reloadAllMcp,
    onExtensionsChange: async () => {
      await harness.extensions.discover({ reloadActive: true });
      await reloadAllMcp();
      broadcast("extension-discovery-changed", { reason: "watcher" });
      broadcast("skills-changed", { reason: "extensions" });
      broadcast("commands-changed", { reason: "extensions" });
    },
    onSkillsChange: () => {
      broadcast("skills-changed", { reason: "watcher" });
    },
    onCommandsChange: () => {
      broadcast("commands-changed", { reason: "watcher" });
    },
    onMemorySettingsChange: async () => {
      const settings = await readMemorySettings(memorySettingsPath);
      runtime.get(MemorySettingsServiceToken).setSettings(settings);
    },
  });
  automationScheduler.start();
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const serverSessionsDirectory = runtime.get(SessionDirectoryToken);
  retainWorkspaceIndexDb(serverSessionsDirectory);
  console.log(`VibeHarness server listening at http://${host}:${actualPort}`);

  return {
    port: actualPort,
    close: async () => {
      automationScheduler.stop();
      if (workspaceChangeTimer) {
        clearTimeout(workspaceChangeTimer);
        workspaceChangeTimer = undefined;
      }
      pendingWorkspaceChange = undefined;
      workspaceWatcher.close();
      runtimeConfigWatcher.close();
      unsubscribeApprovals();
      unsubscribeApprovalSettled();
      unsubscribeAskUsers();
      unsubscribeAskUserResolutions();
      activeRuns.abortAll("Agent server is shutting down.");
      notifyDesktopSessionExit();
      for (const client of eventClients) client.end();
      eventClients.clear();
      approvals.close();
      askUsers.close();
      await mcpManager.dispose();
      await new Promise<void>((resolveClose, reject) => {
        server.close((error) => error ? reject(error) : resolveClose());
      });
      await harness.dispose();
      releaseWorkspaceIndexDb(serverSessionsDirectory);
    },
  };
}

function readMcpCredentialEnvironment(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([name, value]) =>
      isSafeMcpCredentialName(name) && typeof value === "string" && value.length > 0,
    )) as Record<string, string>;
  } catch {
    console.error("Saved MCP credentials could not be loaded; MCP servers requiring them will remain disconnected.");
    return {};
  }
}

if (import.meta.main) {
  const running = await startServer();
  const stop = (): void => { void running.close().finally(() => process.exit(0)); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
