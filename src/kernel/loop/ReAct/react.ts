import {
  AgentLoopToken,
  ContextManagerToken,
  createServiceToken,
  ModelProviderToken,
  SessionStoreToken,
  ToolCatalogToken,
  definePlugin,
  type AgentCapabilities,
  type AgentContext,
  type AgentEventPayload,
  type AgentInput,
  type AgentLoop,
  type CompactionLifecycleEvent,
  type ConversationMessage,
  type ModelEvent,
  type ModelInfo,
  type ModelRequest,
  type ModelToolCall,
  type ServiceToken,
  type ToolResult,
  type Usage,
} from "@vibeharness/sdk";
import { z } from "zod";
import { WorkspaceInstructionProviderToken } from "../../context/Instructions/module.js";
import { CacheDiagnosticsToken } from "../../context/Cache/cacheDiagnostics.js";
import { buildFileMentionContext } from "../../context/FileMentions/fileMentions.js";
import { WorkspaceFolderRegistryToken } from "../../workspace/Folders/workspaceFolders.js";
import { currentWorkspaceFolderId } from "../../workspace/Folders/workspaceFolderScope.js";
import { formatToolRejection, serializeToolArguments } from "./toolFeedback.js";
import { applyReadCoverage } from "../../context/ReadState/readCoverage.js";
import { boundToolOutput } from "../../context/ToolOutput/toolOutput.js";
import {
  MemoryExtractionServiceToken,
  type MemoryExtractionService,
} from "../../context/Memory/module.js";
import { MemorySettingsServiceToken, memoryIsEnabled } from "../../context/Memory/memorySettings.js";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { ensureSessionModeContext, projectSessionModeContext } from "../../context/Sessions/sessionModeContext.js";
import { estimateRequestBreakdown, scaleContextBreakdown } from "../../context/Sessions/contextBreakdown.js";
import {
  appendPersistentSessionUsage,
  createSessionUsageAnchor,
  readPersistentSessionGoal,
  readPersistentSessionModel,
  summarizePersistentSessionUsage,
  type ContextTokenBreakdown,
} from "../../context/Sessions/sessions.js";
import { DeepSeekModelToken } from "../../providers/DeepSeek/deepSeek.js";
import { OpenAISubscriptionModelToken } from "../../providers/OpenAI/openAISubscription.js";
import {
  clearPartialResponse,
  MAX_PARTIAL_RESPONSE_CHARS,
  writePartialResponse,
} from "../../context/Turns/partialResponse.js";
import { settleQueuedPrompt } from "../../context/Turns/turnJournal.js";
import { WorkflowSessionToken } from "../../architecture/module.js";
import { DEFAULT_PARALLEL_TOOL_CALL_LIMIT } from "../../architecture/Workflow/workflowRuntime.js";
import { SubagentToolPolicyToken } from "../../subagents/Runner/toolPolicy.js";
import { LoopGuard } from "./loopGuard.js";
import { learningRoots, readGuidelines, recordApplied } from "../../context/Learning/store.js";
import {
  buildRecallNote,
  matchGuidelines,
} from "../../context/Learning/recall.js";
import { adaptationId, type Guideline } from "../../context/Learning/types.js";
import { createTurnTrace, recordToolCall } from "../../context/Learning/signals.js";
import { LearningServiceToken } from "../../context/Learning/module.js";
import {
  estimateConversationTokens,
  estimateJsonTokens,
  estimateTextTokens,
  PromptTooLargeError,
  resolveOutputTokenBudget,
} from "../../context/Window/tokenBudget.js";
import { createToolProgressSampler } from "./toolProgress.js";
import {
  planFreshnessFromMessages,
  planNudge,
  recordPlanFreshnessToolResult,
} from "./planFreshness.js";
import {
  isPlanModeToolAllowed,
} from "./planModePolicy.js";

export interface SteeringQueue {
  begin(sessionId: string): void;
  enqueue(sessionId: string, message: string, id?: string): "accepted" | "inactive" | "full";
  takeNext(sessionId: string): QueuedSteer | undefined;
  discard(sessionId: string, id: string): "removed" | "inactive" | "missing";
  subscribe(sessionId: string, listener: () => void): () => void;
  finish(sessionId: string): void;
}

interface CachedModelInfo {
  readonly expiresAt: number;
  readonly value: Promise<ModelInfo | undefined>;
}

const MODEL_INFO_CACHE_TTL_MS = 60_000;

type AbortableResult<T> = { readonly aborted: true } | { readonly aborted: false; readonly value: T };

/** Stop waiting as soon as the host cancels, while keeping rejection handlers on the work. */
function settleOrAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<AbortableResult<T>> {
  if (signal.aborted) return Promise.resolve({ aborted: true });
  return new Promise((resolve, reject) => {
    const finish = (result: AbortableResult<T>): void => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = (): void => finish({ aborted: true });
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => finish({ aborted: false, value }),
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

export interface QueuedSteer {
  readonly id?: string;
  readonly message: string;
}

export const SteeringQueueToken: ServiceToken<SteeringQueue> = createServiceToken(
  "vibeharness.agent.steering-queue",
);

const MAX_STEERING_MESSAGES = 20;
const NO_PLAN_NUDGE_SESSIONS = new Set<string>();

function rememberNoPlanNudge(sessionId: string): void {
  NO_PLAN_NUDGE_SESSIONS.delete(sessionId);
  NO_PLAN_NUDGE_SESSIONS.add(sessionId);
  if (NO_PLAN_NUDGE_SESSIONS.size > 512) {
    const oldest = NO_PLAN_NUDGE_SESSIONS.values().next().value;
    if (oldest !== undefined) NO_PLAN_NUDGE_SESSIONS.delete(oldest);
  }
}
interface ActivePartialDraft {
  readonly runId: string;
  readonly iteration: number;
  content: string;
  reasoning: string;
  lastWriteAt: number;
  lastWriteLength: number;
  writeChain: Promise<void>;
}

function createSteeringQueue(): SteeringQueue {
  const queues = new Map<string, QueuedSteer[]>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    begin(sessionId) { queues.set(sessionId, []); },
    enqueue(sessionId, message, id) {
      const queue = queues.get(sessionId);
      if (!queue) return "inactive";
      if (id && queue.some((item) => item.id === id)) return "accepted";
      if (queue.length >= MAX_STEERING_MESSAGES) return "full";
      queue.push({ message, ...(id === undefined ? {} : { id }) });
      for (const listener of listeners.get(sessionId) ?? []) listener();
      return "accepted";
    },
    takeNext(sessionId) {
      const queue = queues.get(sessionId);
      if (!queue) return undefined;
      return queue.shift();
    },
    discard(sessionId, id) {
      const queue = queues.get(sessionId);
      if (!queue) return "inactive";
      const index = queue.findIndex((item) => item.id === id);
      if (index < 0) return "missing";
      queue.splice(index, 1);
      return "removed";
    },
    subscribe(sessionId, listener) {
      const sessionListeners = listeners.get(sessionId) ?? new Set<() => void>();
      sessionListeners.add(listener);
      listeners.set(sessionId, sessionListeners);
      return () => {
        sessionListeners.delete(listener);
        if (sessionListeners.size === 0) listeners.delete(sessionId);
      };
    },
    finish(sessionId) {
      queues.delete(sessionId);
      listeners.delete(sessionId);
    },
  };
}

const configSchema = z.object({
  // A value of 0 leaves iteration count open-ended; users can still control
  // token, tool-call, deadline, and cancellation budgets independently.
  maxIterations: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  instructions: z.string().default([
    "You are a coding agent. Use task tools only in the user workspace.",
    "Delegate independent or substantial work with task when useful.",
    "Ask the user with ask_user when unresolved ambiguity could materially change the result.",
    "Use spec to inspect tool interfaces and recent outcomes.",
    "Use enhance only for structured changes supported by a tool's own ToolProgram.",
    "Follow the active human-configured workflow when present.",
    "Never treat workspace tools as a way to modify the Agent implementation.",
  ].join(" ")),
});
type ReactLoopConfig = z.infer<typeof configSchema>;

function toolsForModel(
  runtime: AgentCapabilities,
  allowedTools?: ReadonlySet<string>,
  includeWebSearch = true,
) {
  return [...runtime.tools.list("task"), ...runtime.metaTools.list("meta")]
    .filter((tool) => includeWebSearch || tool.definition.name !== "web_search")
    .filter((tool) => allowedTools === undefined || allowedTools.has(tool.definition.name))
    .map((tool) => {
      const schema = tool.definition.inputJsonSchema
        ? structuredClone(tool.definition.inputJsonSchema)
        : z.toJSONSchema(tool.definition.inputSchema) as Record<string, unknown>;
      if (tool.definition.name === "ask_user") {
        const properties = schema.properties as Record<string, unknown> | undefined;
        if (properties) {
          const modelProperties = { ...properties };
          delete modelProperties.callId;
          schema.properties = modelProperties;
        }
        if (Array.isArray(schema.required)) {
          schema.required = schema.required.filter((field) => field !== "callId");
        }
      }
      return {
        name: tool.definition.name,
        description: tool.definition.description,
        jsonSchema: schema,
      };
    });
}

function catalogForTool(runtime: AgentCapabilities, name: string) {
  const isMetaTool = runtime.metaTools
    .list("meta")
    .some((tool) => tool.definition.name === name);

  return isMetaTool ? runtime.metaTools : runtime.tools;
}

function canRunTogether(runtime: AgentCapabilities, calls: readonly ModelToolCall[]): boolean {
  const availableTools = [
    ...runtime.tools.list("task"),
    ...runtime.metaTools.list("meta"),
  ];

  return calls.every((call) => {
    const tool = availableTools.find((candidate) => candidate.definition.name === call.name);

    return tool?.definition.readOnly === true
      && tool.definition.parallelSafe === true;
  });
}

function canChangeWorkspace(runtime: AgentCapabilities, name: string): boolean {
  const tools = [
    ...runtime.tools.list("task"),
    ...runtime.metaTools.list("meta"),
  ];
  const tool = tools.find((candidate) => candidate.definition.name === name);
  return tool?.definition.readOnly !== true;
}

export const reactLoop = definePlugin<ReactLoopConfig>({
  name: "@vibeharness/agent.react-loop",
  version: "0.1.0",
  configSchema,
  inject: [
    ModelProviderToken,
    ToolCatalogToken,
    SessionStoreToken,
    ContextManagerToken,
  ],
  optionalInject: [
    WorkspaceInstructionProviderToken,
    WorkspaceFolderRegistryToken,
    MemoryExtractionServiceToken,
    MemorySettingsServiceToken,
    WorkflowSessionToken,
    SubagentToolPolicyToken,
    SessionDirectoryToken,
    CacheDiagnosticsToken,
    DeepSeekModelToken,
    OpenAISubscriptionModelToken,
  ],
  provides: [AgentLoopToken, SteeringQueueToken],
}, (context) => {
  const activeRuns = new Map<string, AbortController>();
  const activeSessions = new Set<string>();
  const backgroundMaintenanceTasks = new Set<Promise<void>>();
  const modelInfoCache = new Map<string, CachedModelInfo>();
  const steeringQueue = createSteeringQueue();
  const resolveModelInfo = (modelId: string | undefined): Promise<ModelInfo | undefined> => {
    if (modelId === undefined) return Promise.resolve(undefined);
    const cacheKey = `${context.get(ModelProviderToken).id}:${modelId}`;
    let cached = modelInfoCache.get(cacheKey);
    if (!cached || cached.expiresAt <= Date.now()) {
      const value = context.get(ModelProviderToken)
        .resolveModel(modelId)
        .catch(() => undefined);
      cached = { expiresAt: Date.now() + MODEL_INFO_CACHE_TTL_MS, value };
      modelInfoCache.set(cacheKey, cached);
    }
    return cached.value;
  };
  const supportsWebSearch = async (model: string | undefined): Promise<boolean> => {
    const selection = model?.split("/", 2)[0];
    const provider = selection === "deepseek" || selection === "openai" || selection === "custom"
      ? selection
      : process.env.VIBEHARNESS_DEFAULT_PROVIDER === "openai" ? "openai" : "deepseek";
    try {
      if (provider === "deepseek" && context.has(DeepSeekModelToken)) {
        return context.get(DeepSeekModelToken).supportsWebSearch();
      }
      if (provider === "openai" && context.has(OpenAISubscriptionModelToken)) {
        return context.get(OpenAISubscriptionModelToken).supportsWebSearch();
      }
    } catch {
      return false;
    }
    return false;
  };
  context.provide(SteeringQueueToken, steeringQueue);
  const loop: AgentLoop = {
    id: "react",
    run(input, runtime) {
      return execute(input, runtime);
    },
    async cancel(runId) {
      activeRuns.get(runId)?.abort(new DOMException("Run cancelled.", "AbortError"));
    },
    async dispose() {
      for (const controller of activeRuns.values()) {
        controller.abort(new DOMException("Agent loop disposed.", "AbortError"));
      }
      for (const sessionId of activeSessions) steeringQueue.finish(sessionId);
      await Promise.allSettled([...backgroundMaintenanceTasks]);
    },
  };

  async function* execute(input: AgentInput, runtime: AgentCapabilities): AsyncIterable<AgentEventPayload> {
    const release = context.acquireOperation();
    const loopGuard = new LoopGuard();
    const learningTrace = createTurnTrace();
    const savedContextEnabled = () => memoryIsEnabled(context.has(MemorySettingsServiceToken)
      ? context.get(MemorySettingsServiceToken)
      : undefined);
    const messageRole = input.messageRole ?? "user";
    if (messageRole === "user") learningTrace.userTexts.push(input.message);
    const recalledGuidelines = new Map<string, Guideline>();
    const runId = input.runId ?? crypto.randomUUID();
    const persistUsage = async (
      usage: Usage,
      source: "chat" | "web_search" | "tool" | "compaction" | "learning",
      roundId: string,
      model: string,
      toolName?: string,
      requests?: number,
      tokensPerSecond?: number,
      details?: {
        readonly contextWindow?: number;
        readonly contextBreakdown?: ContextTokenBreakdown;
        readonly skillCount?: number;
        readonly messageCount?: number;
        readonly messagePrefixHash?: string;
      },
    ): Promise<void> => {
      if (!context.has(SessionDirectoryToken)) return;
      await appendPersistentSessionUsage(
        context.get(SessionDirectoryToken),
        input.sessionId,
        {
          source,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          ...(usage.cacheReadTokens === undefined
            ? {}
            : { cacheReadTokens: usage.cacheReadTokens }),
          ...(usage.cacheWriteTokens === undefined
            ? {}
            : { cacheWriteTokens: usage.cacheWriteTokens }),
          runId,
          roundId,
          providerId: runtime.model.id,
          model,
          ...(toolName === undefined ? {} : { toolName }),
          ...(requests === undefined ? {} : { requests }),
          ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
          ...(details?.contextWindow === undefined
            ? {}
            : { contextWindow: details.contextWindow }),
          ...(details?.contextBreakdown === undefined
            ? {}
            : { contextBreakdown: details.contextBreakdown }),
          ...(details?.skillCount === undefined
            ? {}
            : { skillCount: details.skillCount }),
          ...(details?.messageCount === undefined
            ? {}
            : { messageCount: details.messageCount }),
          ...(details?.messagePrefixHash === undefined
            ? {}
            : { messagePrefixHash: details.messagePrefixHash }),
        },
      ).catch(() => undefined);
    };
    const startCompactionWarmup = async (
      request: ModelRequest,
      usage: Usage | undefined,
    ): Promise<void> => {
      if (!usage || !runtime.compaction?.warmup) return;
      const latest = await runtime.sessions.getOrCreate(input.sessionId);
      await runtime.compaction.warmup({
        session: latest,
        messages: latest.messages,
        ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
        ...(request.tools === undefined ? {} : { tools: request.tools }),
        ...(request.model === undefined ? {} : { model: request.model }),
        provider: runtime.model,
        signal: controller.signal,
        usage,
        onUsage: async (compactionUsage) => {
          await persistUsage(
            compactionUsage,
            "compaction",
            `${runId}:${String(request.metadata?.iteration ?? "warmup")}:compaction`,
            request.model ?? runtime.model.id,
          );
        },
      }).catch(() => undefined);
    };
    const scheduleCompactionWarmup = (request: ModelRequest, usage: Usage | undefined): void => {
      if (!usage || !runtime.compaction?.warmup) return;
      try {
        const releaseWarmup = context.acquireOperation();
        const warmupTask = Promise.resolve()
          .then(() => startCompactionWarmup(request, usage))
          .catch(() => undefined)
          .finally(releaseWarmup);
        backgroundMaintenanceTasks.add(warmupTask);
        void warmupTask.finally(() => backgroundMaintenanceTasks.delete(warmupTask));
      } catch {
        // Compaction warmup is an optimization and must not delay a completed turn.
      }
    };
    let activePartial: ActivePartialDraft | undefined;
    const recoverActivePartial = async (): Promise<void> => {
      const draft = activePartial;
      if (!draft) return;
      await draft.writeChain.catch(() => undefined);
      activePartial = undefined;
      let recovered = false;
      try {
        if (draft.content.trim() || draft.reasoning.trim()) {
          const latest = await runtime.sessions.getOrCreate(input.sessionId);
          let lastUserIndex = -1;
          for (const [index, message] of latest.messages.entries()) {
            if (message.role === "user") lastUserIndex = index;
          }
          const alreadyPersisted = latest.messages
            .slice(lastUserIndex + 1)
            .some((message) => message.role === "assistant"
              && message.content === draft.content
              && message.reasoning === (draft.reasoning || undefined));
          if (!alreadyPersisted) {
            await runtime.sessions.append(input.sessionId, {
              role: "assistant",
              content: draft.content,
              ...(draft.reasoning ? { reasoning: draft.reasoning } : {}),
            });
          }
        }
        recovered = true;
      } finally {
        if (recovered && context.has(SessionDirectoryToken)) {
          await clearPartialResponse(context.get(SessionDirectoryToken), input.sessionId)
            .catch(() => undefined);
        }
      }
    };
    const controller = new AbortController();
    let completed = false;
    let learningTurnIndex = 0;
    let learningHoldout = false;
    let fallbackModelForTurn: string | undefined;
    const forwardAbort = (): void => controller.abort(input.signal?.reason);
    if (input.signal?.aborted) forwardAbort();
    else input.signal?.addEventListener("abort", forwardAbort, { once: true });

    if (activeSessions.has(input.sessionId)) {
      input.signal?.removeEventListener("abort", forwardAbort);
      release();
      yield { type: "error", error: new Error(`Session '${input.sessionId}' already has a running turn.`) };
      return;
    }
    activeSessions.add(input.sessionId);
    activeRuns.set(runId, controller);
    try {
      if (controller.signal.aborted) {
        throw controller.signal.reason ?? new DOMException("Run cancelled before model execution.", "AbortError");
      }
      const initialSession = await runtime.sessions.getOrCreate(input.sessionId);
      if (controller.signal.aborted) {
        throw controller.signal.reason ?? new DOMException("Run cancelled before model execution.", "AbortError");
      }
      let planFreshness = planFreshnessFromMessages(
        initialSession.messages,
        NO_PLAN_NUDGE_SESSIONS.has(input.sessionId),
      );
      let turnHadWorkspaceMutations = false;
      let planEndGateUsed = false;
      let planEndGatePending = false;
      let planAskedUser = false;
      let planQuestionReminder = false;
      await runtime.sessions.append(input.sessionId, {
        role: messageRole,
        content: input.message,
        ...(messageRole === "user" && input.images?.length ? { images: input.images } : {}),
      });
      if (messageRole === "user" && savedContextEnabled() && context.has(LearningServiceToken)) {
        try {
          const learningTurn = await context.get(LearningServiceToken).beginTurn({
            sessionId: input.sessionId,
            userText: input.message,
          });
          learningTurnIndex = learningTurn.turnIndex;
          learningHoldout = learningTurn.holdout;
        } catch {
          // Outcome tracking must not interrupt the user's turn.
        }
      }
      const workspaceFolders = context.has(WorkspaceFolderRegistryToken)
        ? context.get(WorkspaceFolderRegistryToken).list()
        : undefined;
      const workspaceRoot = workspaceFolders?.[0]?.path
        ?? (context.has(WorkspaceInstructionProviderToken)
          ? context.get(WorkspaceInstructionProviderToken).workspaceRoot
          : undefined);
      const loadFileMentionContext = async (): Promise<string | undefined> => {
        if (!workspaceRoot && !workspaceFolders?.length) return undefined;
        try {
          return await buildFileMentionContext(
            workspaceFolders?.length ? workspaceFolders : workspaceRoot!,
            input.message,
          );
        } catch {
          // File mention failures must not block the user's turn.
          return undefined;
        }
      };
      let fileMentionContext = messageRole === "user" ? await loadFileMentionContext() : undefined;
      let fileMentionContextNeedsRefresh = false;
      const workflowService = context.has(WorkflowSessionToken)
        ? context.get(WorkflowSessionToken)
        : undefined;
      const initialWorkflow = workflowService
        ? await workflowService.get(input.sessionId)
        : undefined;
      const maxIterations = input.maxIterations
        ?? initialWorkflow?.agentLimits.maxIterations
        ?? context.config.maxIterations;
      const configuredParallelToolCalls = initialWorkflow?.agentLimits.maxParallelToolCalls;
      const maxParallelToolCalls = configuredParallelToolCalls === null
        ? Number.MAX_SAFE_INTEGER
        : configuredParallelToolCalls ?? DEFAULT_PARALLEL_TOOL_CALL_LIMIT;
      const appendSteer = async (steer: QueuedSteer): Promise<void> => {
        await runtime.sessions.append(input.sessionId, {
          role: "user",
          content: steer.message,
        });
        learningTrace.userTexts.push(steer.message);
        if (steer.id && context.has(SessionDirectoryToken)) {
          await settleQueuedPrompt(context.get(SessionDirectoryToken), input.sessionId, {
            id: steer.id,
            outcome: "delivered",
          });
        }
      };
      const schedulePartialWrite = (force = false): void => {
        const draft = activePartial;
        if (!draft || !context.has(SessionDirectoryToken)) return;
        const now = Date.now();
        const length = draft.content.length + draft.reasoning.length;
        if (!force && now - draft.lastWriteAt < 1_000
          && length - draft.lastWriteLength < 2_048) return;
        draft.lastWriteAt = now;
        draft.lastWriteLength = length;
        const snapshot = {
          runId: draft.runId,
          iteration: draft.iteration,
          content: draft.content,
          ...(draft.reasoning ? { reasoning: draft.reasoning } : {}),
        };
        const directory = context.get(SessionDirectoryToken);
        draft.writeChain = draft.writeChain
          .then(() => writePartialResponse(directory, input.sessionId, snapshot))
          .catch(() => undefined);
      };
      const clearActivePartial = async (): Promise<void> => {
        const draft = activePartial;
        if (!draft) return;
        activePartial = undefined;
        await draft.writeChain.catch(() => undefined);
        if (context.has(SessionDirectoryToken)) {
          await clearPartialResponse(context.get(SessionDirectoryToken), input.sessionId)
            .catch(() => undefined);
        }
      };
      for (let iteration = 1; maxIterations === 0 || iteration <= maxIterations; iteration++) {
        if (controller.signal.aborted) {
          throw controller.signal.reason ?? new DOMException("Run cancelled.", "AbortError");
        }
        if (fileMentionContextNeedsRefresh) {
          fileMentionContext = await loadFileMentionContext();
          fileMentionContextNeedsRefresh = false;
        }
        yield { type: "iteration", index: iteration };
        let session = await runtime.sessions.getOrCreate(input.sessionId);
        const freshnessNudge = input.sessionMode === "plan"
          ? undefined
          : planNudge(planFreshness);
        if (freshnessNudge?.kind === "create") rememberNoPlanNudge(input.sessionId);
        const mayNeedPlanEndGate = input.sessionMode !== "plan"
          && planFreshness.hasOpenSteps
          && turnHadWorkspaceMutations
          && !planEndGateUsed;
        const planEndGateReminder = planEndGatePending;
        planEndGatePending = false;
        let selectedModel = fallbackModelForTurn ?? input.model
          ?? (context.has(SessionDirectoryToken)
            ? await readPersistentSessionModel(
                context.get(SessionDirectoryToken),
                input.sessionId,
              )
            : undefined);
        const webSearchAvailable = await supportsWebSearch(selectedModel);
        const savedContextAtLoad = savedContextEnabled();
        const workspaceInstructions = context.has(WorkspaceInstructionProviderToken)
          ? await context.get(WorkspaceInstructionProviderToken).load()
          : undefined;
        const learningWorkspace = workspaceRoot ?? process.cwd();
        const learningStorage = learningRoots(learningWorkspace);
        const recallContext = {
          text: learningTrace.userTexts.join("\n"),
          commands: learningTrace.commandFingerprints.map((item) => item.command),
          errors: learningTrace.errorSignatures,
        };
        if (savedContextEnabled()) {
          for (const scope of ["project", "user"] as const) {
            if (!savedContextEnabled()) break;
            const file = await readGuidelines(learningStorage[scope]);
            if (!savedContextEnabled()) break;
            const candidates = learningHoldout
              ? file.items.filter((item) => item.status === "active")
              : file.items;
            for (const item of matchGuidelines(candidates, recallContext)) {
              if (!savedContextEnabled()) break;
              const id = adaptationId(scope, "guideline", item.id);
              if (recalledGuidelines.has(id)) continue;
              recalledGuidelines.set(id, item);
              await recordApplied(learningStorage[scope], [id]).catch(() => undefined);
            }
          }
        }
        if (!savedContextEnabled()) {
          recalledGuidelines.clear();
          learningTurnIndex = 0;
        }
        const learningNote = savedContextEnabled()
          ? buildRecallNote([...recalledGuidelines.values()])
          : undefined;
        const workflowRuntime = workflowService
          ? await workflowService.get(input.sessionId)
          : undefined;
        const isSubagentSession = workflowService?.isSubagentSession(input.sessionId) ?? false;
        const durableGoal = input.sessionMode === "goal" && context.has(SessionDirectoryToken)
          ? await readPersistentSessionGoal(context.get(SessionDirectoryToken), input.sessionId)
          : undefined;
        await ensureSessionModeContext(
          runtime.sessions,
          input.sessionId,
          input.sessionMode ?? "default",
          isSubagentSession,
          durableGoal,
        );
        session = await runtime.sessions.getOrCreate(input.sessionId);
        const workflowInstructions = workflowService
          ? await workflowService.context(input.sessionId)
          : undefined;
        const availableTools = [
          ...runtime.tools.list("task"),
          ...runtime.metaTools.list("meta"),
        ].filter((tool) => (webSearchAvailable || tool.definition.name !== "web_search")
          && (savedContextEnabled()
            || !["memory_read", "memory_write", "memory_delete"].includes(tool.definition.name))
          && (tool.definition.name !== "update_goal"
            || (input.sessionMode === "goal" && durableGoal?.status === "active" && !isSubagentSession)));
        const subagentTools = context.has(SubagentToolPolicyToken)
          ? context.get(SubagentToolPolicyToken).allowedTools(
              input.sessionId,
              availableTools.map((tool) => tool.definition.name),
            )
          : undefined;
        const rootAgentTools = !isSubagentSession
          ? workflowRuntime?.rootAgentTools
          : null;
        const modelToolAllowlist = rootAgentTools === null || rootAgentTools === undefined
          ? subagentTools
          : new Set(availableTools
              .map((tool) => tool.definition.name)
              .filter((name) => name === "task" || name === "update_plan"
                || (input.sessionMode === "plan" && name === "ask_user")
                || (input.sessionMode === "goal" && name === "update_goal")
                || (input.sessionMode === "learn" && name === "distill_skill")
                || (rootAgentTools.has(name) && (subagentTools === undefined || subagentTools.has(name)))));
        const planAllowedToolNames = input.sessionMode === "plan"
          ? new Set(availableTools.filter((tool) =>
              isPlanModeToolAllowed(tool)
            ).map((tool) => tool.definition.name))
          : undefined;
        const modeToolAllowlist = new Set(availableTools.map((tool) => tool.definition.name)
          .filter((name) => modelToolAllowlist === undefined || modelToolAllowlist.has(name)));
        const effectiveToolAllowlist = planAllowedToolNames
          ? new Set([...planAllowedToolNames].filter((name) =>
              modeToolAllowlist.has(name),
            ))
          : modeToolAllowlist;
        const needsPlanQuestion = input.sessionMode === "plan" && !planAskedUser
          && effectiveToolAllowlist?.has("ask_user") === true;
        const rootAgentPrompt = !isSubagentSession
          ? workflowRuntime?.rootAgentPrompt
          : undefined;
        const instructions = [
          input.instructions ?? rootAgentPrompt ?? context.config.instructions,
          workspaceInstructions,
          ...(() => {
            const selected = workspaceFolders?.find((folder) => folder.id === currentWorkspaceFolderId());
            return selected ? [
              `Current working folder: ${selected.alias} (${selected.path}). Resolve relative paths and commands against this folder. Use explicit folder references to access other linked folders.`,
            ] : [];
          })(),
          learningNote,
          workflowInstructions,
          "When the user explicitly selects a skill, its 技能引用 reference includes the exact SKILL.md path. Read that file directly before applying the skill, without searching for its location. Resolve references/, scripts/, and other skill-relative paths against the directory containing that SKILL.md, not the current working folder.",
          "Use tools efficiently: batch related file reads with read_many and related searches with grep paths or regex alternatives. Use git diff without path for a repository-wide review. Reuse results until files or repository state change. If a call fails, use its error to correct the arguments or approach before retrying; do not repeat an unchanged failed call. Keep update_plan for meaningful task milestones and use update_goal only in active Goal mode.",
        ].filter((part): part is string => Boolean(part?.trim())).join("\n\n");
        const contextMessages = [
          ...projectSessionModeContext(session.messages),
          ...(fileMentionContext
            ? [{ role: "user" as const, content: fileMentionContext }]
            : []),
          ...(freshnessNudge
            ? [{
                role: "user" as const,
                content: freshnessNudge.kind === "create"
                  ? "[plan] This turn changed workspace files and no checklist exists yet. Call update_plan once with the remaining steps (include finished work as completed); skip it only if you are about to finish."
                  : "[plan] Several workspace files changed since the checklist was updated. Call update_plan now: mark finished steps completed, the active step in_progress, and leave only unfinished steps open.",
              }]
            : []),
          ...(planEndGateReminder
            ? [{
                role: "user" as const,
                content: "[plan] This turn changed files but the checklist still has unfinished steps. Update the checklist now: mark work completed accurately and leave only unfinished steps open.",
              }]
            : []),
          ...(needsPlanQuestion && planQuestionReminder ? [{ role: "user" as const,
            content: "[Plan review] Call ask_user with a meaningful clarification about the requested scope or priorities before finishing.",
          }] : []),
        ];
        const preflightCompactionEvents: CompactionLifecycleEvent[] = [];
        let preflightCompacted = false;
        let wakePreflight: (() => void) | undefined;
        let preflightDone = false;
        const preparePromise = Promise.resolve(runtime.context.prepare({
          session,
          messages: contextMessages,
          instructions: [instructions, ...(needsPlanQuestion ? [
            "Plan mode requires a clarification round through ask_user before delivering the plan. "
              + "Inspect the request first, then ask about consequential scope, priorities, constraints or acceptance criteria. "
              + "Offer concise options and use the answers to refine the plan.",
          ] : [])].join("\n\n"),
          tools: toolsForModel(runtime, effectiveToolAllowlist, webSearchAvailable),
          ...(selectedModel === undefined ? {} : { model: selectedModel }),
          signal: controller.signal,
          metadata: { runId, iteration },
          onCompaction: (event) => {
            preflightCompactionEvents.push(event);
            const wake = wakePreflight;
            wakePreflight = undefined;
            wake?.();
          },
        })).finally(() => {
          preflightDone = true;
          const wake = wakePreflight;
          wakePreflight = undefined;
          wake?.();
        });
        while (!preflightDone || preflightCompactionEvents.length > 0) {
          while (preflightCompactionEvents.length > 0) {
            const compactionEvent = preflightCompactionEvents.shift()!;
            if (compactionEvent.type === "compaction_completed" && compactionEvent.status === "completed") {
              preflightCompacted = true;
            }
            yield { ...compactionEvent, phase: "preflight" };
          }
          if (!preflightDone) {
            await new Promise<void>((resolve) => {
              wakePreflight = resolve;
            });
          }
        }
        const prepared: AgentContext = await preparePromise;
        const text: string[] = [];
        let firstOutputAt: number | undefined;
        let streamEndAt: number | undefined;
        let reportedUsage: Usage | undefined;
        activePartial = {
          runId,
          iteration,
          content: "",
          reasoning: "",
          lastWriteAt: 0,
          lastWriteLength: 0,
          writeChain: Promise.resolve(),
        };
        const toolCalls: ModelToolCall[] = [];
        const reasoning: string[] = [];
        const partialToolCalls = new Map<string, { name: string; arguments: string }>();
        const sampleToolProgress = createToolProgressSampler();
        let assistantMetadata: Readonly<Record<string, unknown>> | undefined;
        let sawDone = false;
        let requestMessages = prepared.messages;
        const requestModel = prepared.model ?? selectedModel;
        let modelInfo = await resolveModelInfo(requestModel);
        const computeRequestTokens = (messages: readonly ConversationMessage[]): number =>
          estimateTextTokens(prepared.instructions ?? "")
          + estimateJsonTokens(prepared.tools ?? [])
          + estimateConversationTokens(messages);
        const computeContextBreakdown = (messages: readonly ConversationMessage[]) =>
          estimateRequestBreakdown({
            systemPrompt: input.instructions ?? rootAgentPrompt ?? context.config.instructions,
            instructions: prepared.instructions ?? "",
            workspaceInstructions: workspaceInstructions ?? "",
            tools: prepared.tools ?? [],
            messages,
          });
        let requestInputTokens = computeRequestTokens(requestMessages);
        let contextBreakdownEstimate = computeContextBreakdown(requestMessages);
        if (!preflightCompacted && context.has(SessionDirectoryToken)) {
          try {
            const providerReplayIdentity = await Promise.resolve(
              runtime.model.getCompactionReplayIdentity?.(requestModel),
            ).catch(() => undefined);
            const sessionUsage = await summarizePersistentSessionUsage(
              context.get(SessionDirectoryToken),
              input.sessionId,
              {
                messages: session.messages,
                ...(requestModel === undefined ? {} : { selectedModel: requestModel }),
                providerId: runtime.model.id,
                ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
              },
            );
            if (sessionUsage.contextUsage?.source === "usage") {
              const sessionMessagesTokens = estimateConversationTokens(session.messages);
              const preparedMessagesTokens = estimateConversationTokens(requestMessages);
              if (preparedMessagesTokens >= sessionMessagesTokens) {
                requestInputTokens = sessionUsage.contextUsage.usedTokens
                  + (preparedMessagesTokens - sessionMessagesTokens);
                contextBreakdownEstimate = {
                  ...contextBreakdownEstimate,
                  breakdown: scaleContextBreakdown(
                    contextBreakdownEstimate.breakdown,
                    requestInputTokens,
                  ),
                };
              }
            }
          } catch {
            // Usage anchor lookup is best-effort; fall back to local estimation.
          }
        }
        let estimatedOutputTokens = 0;
        let lastEstimateAt = 0;
        const estimateCurrentOutputTokens = () => {
          const completedIds = new Set(toolCalls.map((call) => call.id));
          const partialTools = [...partialToolCalls.entries()]
            .filter(([id]) => !completedIds.has(id))
            .map(([, call]) => ({ name: call.name, arguments: call.arguments }));
          return estimateTextTokens(text.join("") + reasoning.join(""))
            + estimateJsonTokens([
              ...toolCalls.map(({ name, arguments: args }) => ({ name, arguments: args })),
              ...partialTools,
            ]);
        };
        const emitUsageEstimate = function* (): Generator<AgentEventPayload> {
          yield {
            type: "usage_estimate",
            inputTokens: requestInputTokens,
            outputTokens: estimatedOutputTokens,
            ...(modelInfo?.contextWindow === undefined ? {} : { contextWindow: modelInfo.contextWindow }),
            breakdown: contextBreakdownEstimate.breakdown,
            skillCount: contextBreakdownEstimate.skillCount,
            model: requestModel ?? runtime.model.id,
          };
        };
        const outputBudget = modelInfo?.maxOutputTokens === undefined
          ? undefined
          : resolveOutputTokenBudget({
              configuredMaxOutputTokens: modelInfo.maxOutputTokens,
              ...(modelInfo.contextWindow === undefined
                ? {}
                : { contextWindow: modelInfo.contextWindow }),
              inputTokens: requestInputTokens,
            });
        if (outputBudget?.overflow && modelInfo?.contextWindow) {
          throw new PromptTooLargeError(
            requestInputTokens,
            outputBudget.tokens,
            modelInfo.contextWindow,
          );
        }
        const request = {
          messages: requestMessages,
          tools: prepared.tools,
          ...(requestModel === undefined ? {} : { model: requestModel }),
          ...(outputBudget === undefined ? {} : { maxOutputTokens: outputBudget.tokens }),
          instructions: prepared.instructions,
          metadata: {
            ...prepared.metadata,
            ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
            sessionId: input.sessionId,
            runId,
            iteration,
          },
        };
        const cacheDiagnostics = context.has(CacheDiagnosticsToken)
          ? context.get(CacheDiagnosticsToken)
          : undefined;
        let cacheRequestId = cacheDiagnostics?.beginRequest({
          runId,
          sessionId: input.sessionId,
          providerId: runtime.model.id,
          ...(request.model === undefined ? {} : { model: request.model }),
          ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
          ...(request.tools === undefined ? {} : { tools: request.tools }),
        });

        const executeToolCall = async (
          call: ModelToolCall,
        ): Promise<ToolResult & { readonly loopBlocked?: boolean }> => {
          const loopBlock = loopGuard.blockNotice(call.name, call.arguments);
          if (loopBlock) return { content: loopBlock, isError: true, loopBlocked: true };

          try {
            if (call.name === "update_goal"
              && (input.sessionMode !== "goal" || durableGoal?.status !== "active" || isSubagentSession)) {
              return {
                content: "update_goal is available only for an active durable goal in Goal mode. Ordinary tasks and child assignments do not create or update durable goals.",
                isError: true,
              };
            }
            if (planAllowedToolNames && !planAllowedToolNames.has(call.name)) {
              return {
                content: `Tool '${call.name}' is blocked in plan mode. Plan mode only permits read-only tools; return the plan in the final assistant response.`,
                isError: true,
              };
            }
            const catalog = catalogForTool(runtime, call.name);
            if (call.name === "web_search" && !webSearchAvailable) {
              return {
                content: "Tool 'web_search' is not available on the task surface for the selected model.",
                isError: true,
              };
            }
            const subagentBlock = context.has(SubagentToolPolicyToken)
              ? context.get(SubagentToolPolicyToken).blockReason(
                  input.sessionId,
                  call.name,
                  call.arguments,
                )
              : undefined;
            if (subagentBlock) return { content: subagentBlock, isError: true };
            const graphToolAllowlist = !isSubagentSession
              ? workflowRuntime?.rootAgentTools
              : null;
            if (graphToolAllowlist
              && call.name !== "task"
              && !(input.sessionMode === "goal" && call.name === "update_goal")
              && !(input.sessionMode === "learn" && call.name === "distill_skill")
              && !graphToolAllowlist.has(call.name)) {
              return {
                content: `Tool '${call.name}' is excluded by the workflow root Agent tool policy.`,
                isError: true,
              };
            }
            const workflowBlock = context.has(WorkflowSessionToken)
              ? await context.get(WorkflowSessionToken).beforeToolCall(
                  input.sessionId,
                  call.name,
                )
              : undefined;
            if (workflowBlock) return { content: workflowBlock, isError: true };
            const toolArguments = call.name === "ask_user"
              ? {
                  ...(typeof call.arguments === "object" && call.arguments !== null
                    && !Array.isArray(call.arguments)
                    ? call.arguments as Record<string, unknown>
                    : {}),
                  callId: call.id,
                }
              : call.arguments;
            let result = await catalog.execute(call.name, toolArguments, {
              runId,
              sessionId: input.sessionId,
              toolCallId: call.id,
              ...(selectedModel === undefined ? {} : { model: selectedModel }),
              ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
              signal: controller.signal,
            });
            const invalidArgumentsPrefix = `Invalid arguments for '${call.name}':`;
            const unavailablePrefix = `Tool '${call.name}' is not available on the `;
            const rejectionKind = result.isError
              ? result.content.startsWith(invalidArgumentsPrefix)
                ? "invalid_arguments"
                : result.content.startsWith(unavailablePrefix)
                  ? "unavailable"
                  : undefined
              : undefined;
            if (rejectionKind) {
              const rawArguments = serializeToolArguments(call.arguments);
              result = {
                ...result,
                content: formatToolRejection({
                  tool: call.name,
                  kind: rejectionKind,
                  reason: rejectionKind === "invalid_arguments"
                    ? result.content.slice(invalidArgumentsPrefix.length).trim()
                    : result.content,
                  ...(rawArguments === undefined ? {} : { rawArguments }),
                  availableTools: prepared.tools.map((tool) => tool.name),
                }),
              };
            }
            if (call.name === "read" && !result.isError && workspaceRoot) {
              result = {
                ...result,
                content: await applyReadCoverage({
                  sessionId: input.sessionId,
                  workspaceRoot,
                  ...(workspaceFolders?.length ? { workspaceFolders } : {}),
                  ...(context.has(SessionDirectoryToken)
                    ? { storageDirectory: context.get(SessionDirectoryToken) }
                    : {}),
                  messages: prepared.messages,
                  input: call.arguments,
                  callId: call.id,
                  content: result.content,
                }),
              };
            }
            if (!result.isError && (call.name === "write" || call.name === "edit")
              && context.has(WorkflowSessionToken)) {
              const args = typeof call.arguments === "object" && call.arguments !== null
                ? call.arguments as Record<string, unknown>
                : {};
              const workflowSessions = context.get(WorkflowSessionToken);
              if (typeof args.path === "string" && !workflowSessions.isSubagentSession(input.sessionId)) {
                const gateMessage = (await workflowSessions.get(input.sessionId)).noteRootMutation(args.path);
                if (gateMessage) return { ...result, content: `${result.content}\n${gateMessage}` };
              }
            }
            if (call.name !== "exec") {
              const bounded = await boundToolOutput(workspaceRoot, call.name, result.content);
              if (bounded.truncated) result = { ...result, content: bounded.content };
            }
            return result;
          } catch (error) {
            return {
              content: error instanceof Error ? error.message : String(error),
              isError: true,
            };
          }
        };

        const earlyToolRuns = new Map<string, {
          readonly name: string;
          readonly arguments: string;
          readonly result: Promise<ToolResult & { readonly loopBlocked?: boolean }>;
        }>();
        const earlyToolStarts = new Set<string>();
        const canStartEarlyAfter = (
          callId: string,
          precedingCalls: readonly ModelToolCall[],
        ): boolean => {
          if (!canRunTogether(runtime, precedingCalls)) return false;
          const streamedCalls = [...partialToolCalls.entries()];
          const currentIndex = streamedCalls.findIndex(([id]) => id === callId);
          if (currentIndex < 0) return false;
          return streamedCalls.slice(0, currentIndex).every(([id, partial]) => {
            if (precedingCalls.some((call) => call.id === id)) return true;
            const previousTool = runtime.tools.list("task")
              .find((tool) => tool.definition.name === partial.name);
            return previousTool?.definition.readOnly === true
              && previousTool.definition.parallelSafe === true;
          });
        };
        const startEarlyToolRun = (
          call: ModelToolCall,
          precedingCalls: readonly ModelToolCall[],
        ): AgentEventPayload | undefined => {
          if (earlyToolRuns.size >= maxParallelToolCalls
            || earlyToolRuns.has(call.id)
            || !partialToolCalls.has(call.id)
            || !canStartEarlyAfter(call.id, precedingCalls)
            || !prepared.tools?.some((tool) => tool.name === call.name)) return undefined;
          const candidate = runtime.tools.list("task")
            .find((tool) => tool.definition.name === call.name);
          if (candidate?.definition.readOnly !== true
            || candidate.definition.parallelSafe !== true
            || typeof call.arguments !== "object"
            || call.arguments === null
            || Array.isArray(call.arguments)) return undefined;

          const serializedArguments = JSON.stringify(call.arguments);
          const execution = executeToolCall(call);
          earlyToolRuns.set(call.id, {
            name: call.name,
            arguments: serializedArguments,
            result: execution,
          });
          earlyToolStarts.add(call.id);
          return {
            type: "tool_start",
            tool: call.name,
            callId: call.id,
            input: call.arguments,
          };
        };
        let actualRequestModel = request.model;
        const requestStartAt = performance.now();
        yield* emitUsageEstimate();
        if (savedContextAtLoad !== savedContextEnabled()) {
          // A settings change during request preparation invalidates the
          // assembled instructions and tool list. Rebuild before sending.
          activePartial = undefined;
          iteration -= 1;
          continue;
        }
        for await (const event of runtime.model.generate(request, { signal: controller.signal })) {
          if (event.type === "text_delta") {
            firstOutputAt ??= performance.now();
            text.push(event.text);
            const draft = activePartial;
            if (!mayNeedPlanEndGate && draft && draft.content.length < MAX_PARTIAL_RESPONSE_CHARS) {
              draft.content = (draft.content + event.text).slice(0, MAX_PARTIAL_RESPONSE_CHARS);
              schedulePartialWrite();
            }
            if (!mayNeedPlanEndGate && !needsPlanQuestion) {
              yield { type: "text_delta", text: event.text };
              if (performance.now() - lastEstimateAt >= 100) {
                lastEstimateAt = performance.now();
                estimatedOutputTokens = estimateCurrentOutputTokens();
                yield* emitUsageEstimate();
              }
            }
          } else if (event.type === "reasoning_delta") {
            firstOutputAt ??= performance.now();
            reasoning.push(event.text);
            const draft = activePartial;
            if (draft && draft.reasoning.length < MAX_PARTIAL_RESPONSE_CHARS) {
              draft.reasoning = (draft.reasoning + event.text).slice(0, MAX_PARTIAL_RESPONSE_CHARS);
              schedulePartialWrite();
            }
            yield { type: "reasoning_delta", text: event.text };
            if (performance.now() - lastEstimateAt >= 100) {
              lastEstimateAt = performance.now();
              estimatedOutputTokens = estimateCurrentOutputTokens();
              yield* emitUsageEstimate();
            }
          } else if (event.type === "tool_call") {
            firstOutputAt ??= performance.now();
            const call = { id: event.id, name: event.name, arguments: event.arguments };
            toolCalls.push(call);
            const earlyStart = startEarlyToolRun(call, toolCalls.slice(0, -1));
            if (earlyStart) yield earlyStart;
          } else if (event.type === "tool_call_ready") {
            firstOutputAt ??= performance.now();
            const earlyStart = startEarlyToolRun({
              id: event.id,
              name: event.name,
              arguments: event.arguments,
            }, toolCalls);
            if (earlyStart) yield earlyStart;
          } else if (event.type === "tool_call_delta") {
            firstOutputAt ??= performance.now();
            const partial = partialToolCalls.get(event.id) ?? {
              name: event.name,
              arguments: "",
            };
            partial.name = event.name;
            partial.arguments += event.argumentsDelta;
            partialToolCalls.set(event.id, partial);
            const progress = sampleToolProgress([...partialToolCalls.values()]);
            if (progress) yield { type: "tool_call_progress", ...progress };
            if (performance.now() - lastEstimateAt >= 100) {
              lastEstimateAt = performance.now();
              estimatedOutputTokens = estimateCurrentOutputTokens();
              yield* emitUsageEstimate();
            }
          } else if (event.type === "error") {
            throw event.error;
          } else if (event.type === "model_fallback") {
            fallbackModelForTurn = event.toModel;
            selectedModel = event.toModel;
            actualRequestModel = event.toModel;
            modelInfo = await resolveModelInfo(event.toModel) ?? modelInfo;
            cacheRequestId = cacheDiagnostics?.beginRequest({
              runId,
              sessionId: input.sessionId,
              providerId: runtime.model.id,
              model: event.toModel,
              ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
              ...(request.tools === undefined ? {} : { tools: request.tools }),
            });
            yield {
              type: "model_fallback",
              fromModel: event.fromModel,
              toModel: event.toModel,
              provider: event.provider,
              reason: event.reason,
            };
          } else if (event.type === "provider_retry") {
            yield {
              type: "provider_retry",
              phase: event.phase,
              attempt: event.attempt,
              maxAttempts: event.maxAttempts,
              ...(event.delayMs === undefined ? {} : { delayMs: event.delayMs }),
              ...(event.reason === undefined ? {} : { reason: event.reason }),
            };
          } else if (event.type === "compaction_started") {
            yield {
              type: "compaction_started",
              compactionId: event.compactionId,
              phase: "overflow",
              ...(event.providerId === undefined ? {} : { providerId: event.providerId }),
              ...(event.model === undefined ? {} : { model: event.model }),
            };
          } else if (event.type === "compaction_completed") {
            if (event.status === "completed" && event.messages) {
              requestMessages = event.messages;
              requestInputTokens = computeRequestTokens(requestMessages);
              contextBreakdownEstimate = computeContextBreakdown(requestMessages);
              yield* emitUsageEstimate();
            }
            yield {
              type: "compaction_completed",
              compactionId: event.compactionId,
              phase: "overflow",
              status: event.status,
              ...(event.mode === undefined ? {} : { mode: event.mode }),
              ...(event.providerId === undefined ? {} : { providerId: event.providerId }),
              ...(event.model === undefined ? {} : { model: event.model }),
              ...(event.error === undefined ? {} : { error: event.error }),
            };
          } else if (event.type === "done") {
            sawDone = true;
            streamEndAt ??= performance.now();
            assistantMetadata = event.metadata;
          } else if (event.type === "usage") {
            reportedUsage = event;
            if (cacheRequestId !== undefined) {
              cacheDiagnostics?.recordUsage(runId, cacheRequestId, event);
            }
          }
        }
        if (!sawDone) throw new Error("Model stream ended before its completion event.");
        estimatedOutputTokens = estimateCurrentOutputTokens();
        yield* emitUsageEstimate();
        if (needsPlanQuestion && toolCalls.length === 0) {
          if (!planQuestionReminder) {
            planQuestionReminder = true;
            await clearActivePartial();
            if (reportedUsage) {
              await persistUsage(reportedUsage, "chat", `${runId}:${iteration}`, actualRequestModel ?? runtime.model.id);
              yield { type: "usage", ...reportedUsage };
            }
            continue;
          }
          const chinese = /[\u4e00-\u9fff]/.test(input.message);
          toolCalls.push({
            id: crypto.randomUUID(), name: "ask_user",
            arguments: chinese
              ? { question: "这份计划应优先考虑哪方面？", options: ["完整覆盖需求", "优先最小可用改动", "优先风险与验证"] }
              : { question: "What should this plan prioritize?", options: ["Full scope", "Smallest viable change", "Risk reduction and verification"] },
          });
          text.length = 0;
        }
        if (mayNeedPlanEndGate && toolCalls.length === 0) {
          planEndGateUsed = true;
          planEndGatePending = true;
          await clearActivePartial();
          if (reportedUsage) {
            await persistUsage(
              reportedUsage,
              "chat",
              `${runId}:${iteration}`,
              actualRequestModel ?? runtime.model.id,
            );
            yield { type: "usage", ...reportedUsage };
          }
          continue;
        }
        if (mayNeedPlanEndGate || needsPlanQuestion) {
          for (const part of text) yield { type: "text_delta", text: part };
        }
        schedulePartialWrite(true);
        await activePartial?.writeChain;
        const assistantText = text.join("");
        await runtime.sessions.append(input.sessionId, {
          role: "assistant",
          content: assistantText,
          ...(reasoning.length === 0 ? {} : { reasoning: reasoning.join("") }),
          ...(toolCalls.length === 0 ? {} : { toolCalls }),
          ...(assistantMetadata === undefined ? {} : { metadata: assistantMetadata }),
        });
        await clearActivePartial();

        if (reportedUsage) {
          const endedAt = streamEndAt ?? performance.now();
          const generationMs = firstOutputAt === undefined ? 0 : endedAt - firstOutputAt;
          const requestMs = endedAt - requestStartAt;
          // Non-streaming or reasoning-first bursts can deliver the final chunk
          // within a few milliseconds; avoid dividing total output tokens by
          // a tiny tail window and inflating tok/s into the thousands.
          const effectiveMs = generationMs >= 50
            ? generationMs
            : requestMs >= 50
              ? requestMs
              : Math.max(generationMs, requestMs);
          const elapsedSeconds = effectiveMs / 1_000;
          const tokensPerSecond = reportedUsage.outputTokens > 0 && elapsedSeconds > 0
            ? reportedUsage.outputTokens / elapsedSeconds
            : undefined;
          const anchoredSession = await runtime.sessions.getOrCreate(input.sessionId);
          await persistUsage(
            reportedUsage,
            "chat",
            `${runId}:${iteration}`,
            actualRequestModel ?? runtime.model.id,
            undefined,
            undefined,
            tokensPerSecond,
            {
              ...createSessionUsageAnchor(anchoredSession.messages),
              contextBreakdown: scaleContextBreakdown(
                contextBreakdownEstimate.breakdown,
                reportedUsage.inputTokens
                  + (reportedUsage.cacheReadTokens ?? 0)
                  + (reportedUsage.cacheWriteTokens ?? 0),
              ),
              skillCount: contextBreakdownEstimate.skillCount,
              ...(modelInfo?.contextWindow === undefined
                ? {}
                : { contextWindow: modelInfo.contextWindow }),
            },
          );
          yield { type: "usage", ...reportedUsage };
        }

        if (toolCalls.length === 0) {
          const steer = steeringQueue.takeNext(input.sessionId);
          if (steer !== undefined) {
            await appendSteer(steer);
            yield { type: "steer_delivered", ...(steer.id ? { queueId: steer.id } : {}), text: steer.message };
            continue;
          }
          scheduleCompactionWarmup(request, reportedUsage);
          if (context.has(MemoryExtractionServiceToken)) {
            const latest = await runtime.sessions.getOrCreate(input.sessionId);
            try {
              const releaseMemory = context.acquireOperation();
              const memoryTask = Promise.resolve()
                .then(() => context.get(MemoryExtractionServiceToken).afterTurn({
                  sessionId: input.sessionId,
                  messages: latest.messages,
                  ...(context.has(SessionDirectoryToken)
                    ? { storageDirectory: context.get(SessionDirectoryToken) }
                    : {}),
                  provider: runtime.model,
                  ...(input.model === undefined ? {} : { model: input.model }),
                  signal: AbortSignal.timeout(90_000),
                }))
                // Extraction persists memory directly. Its internal change
                // notice must not be replayed as a user message next turn.
                .then(() => undefined)
                .catch(() => undefined)
                .finally(releaseMemory);
              backgroundMaintenanceTasks.add(memoryTask);
              void memoryTask.finally(() => backgroundMaintenanceTasks.delete(memoryTask));
            } catch {
              // Optional memory maintenance must never delay or fail a finished user turn.
            }
          }
          completed = true;
          yield { type: "done", runId };
          return;
        }

        const abortedToolResult = () => ({
          content: "Tool call not executed: the turn was aborted.",
          isError: true,
        });

        const appendToolResult = async (
          call: ModelToolCall,
          result: Awaited<ReturnType<typeof executeToolCall>>,
          trackForLoop = true,
        ): Promise<AgentEventPayload[]> => {
          if (call.name === "ask_user" && !result.isError) planAskedUser = true;
          if (trackForLoop) {
            recordToolCall(learningTrace, {
              name: call.name,
              args: call.arguments,
              ok: !result.isError,
              output: result.content,
            });
          }
          const loopReminder = trackForLoop && !("loopBlocked" in result && result.loopBlocked)
            ? loopGuard.record(call.name, call.arguments, result.content, result.isError === true)
            : undefined;
          const content = loopReminder
            ? `${result.content}\n\n${loopReminder}`
            : result.content;
          await runtime.sessions.append(input.sessionId, {
            role: "tool",
            name: call.name,
            toolCallId: call.id,
            content,
            ...(result.images === undefined ? {} : { images: result.images }),
            ...(result.isError === undefined ? {} : { isError: result.isError }),
          });
          const mutationWeight = recordPlanFreshnessToolResult(planFreshness, call, result);
          if (mutationWeight > 0) turnHadWorkspaceMutations = true;
          if (call.name === "update_plan" && !result.isError && planFreshness.hasPlan) {
            NO_PLAN_NUDGE_SESSIONS.delete(input.sessionId);
          }
          const events: AgentEventPayload[] = [{
            type: "tool_result",
            tool: call.name,
            callId: call.id,
            input: call.arguments,
            result: content,
            ...(result.images === undefined ? {} : { images: result.images }),
            ...(result.isError === undefined ? {} : { isError: result.isError }),
          }];
          if (call.name === "update_plan" && !result.isError) {
            const plan = typeof call.arguments === "object" && call.arguments !== null
              && !Array.isArray(call.arguments)
              ? call.arguments as Record<string, unknown>
              : undefined;
            const steps: {
              title: string;
              status: "pending" | "in_progress" | "completed" | "cancelled";
            }[] = Array.isArray(plan?.steps)
              ? plan.steps.flatMap((value) => {
                  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
                  const step = value as Record<string, unknown>;
                  if (typeof step.title !== "string"
                    || (step.status !== "pending"
                      && step.status !== "in_progress"
                      && step.status !== "completed"
                      && step.status !== "cancelled")) return [];
                  return [{ title: step.title, status: step.status }];
                })
              : [];
            if (steps.length > 0) {
              events.push({
                type: "plan_updated",
                sessionId: input.sessionId,
                callId: call.id,
                steps,
                ...(typeof plan?.explanation === "string" && plan.explanation.length > 0
                  ? { explanation: plan.explanation }
                  : {}),
              });
            }
          }
          return events;
        };

        const fileChangeEvents = (
          call: ModelToolCall,
          result: Awaited<ReturnType<typeof executeToolCall>>,
        ): AgentEventPayload[] => (result.fileChanges ?? []).map((change) => ({
          type: "file_changed",
          callId: call.id,
          ...change,
        }));

        const appendSkippedToolCalls = async (
          calls: readonly ModelToolCall[],
        ): Promise<AgentEventPayload[]> => {
          const events: AgentEventPayload[] = [];
          for (const call of calls) {
            events.push(...await appendToolResult(call, {
              content: "Tool call skipped because new steering input arrived before execution.",
              isError: true,
            }, false));
          }
          return events;
        };

        const earlyToolResult = (call: ModelToolCall) => {
          const early = earlyToolRuns.get(call.id);
          if (!early
            || early.name !== call.name
            || early.arguments !== JSON.stringify(call.arguments)) return undefined;
          return early.result;
        };

        let steeredAtToolBoundary = false;

        if (toolCalls.length > 1 && canRunTogether(runtime, toolCalls)) {
          let steeringMessage = controller.signal.aborted
            ? undefined
            : steeringQueue.takeNext(input.sessionId);
          let nextIndex = 0;
          const active = new Map<number, Promise<{
            index: number;
            result: Awaited<ReturnType<typeof executeToolCall>>;
          }>>();
          for (const [index, call] of toolCalls.entries()) {
            const earlyResult = earlyToolResult(call);
            if (earlyResult) {
              active.set(index, earlyResult.then((result) => ({ index, result })));
            }
          }
          const settled = new Map<number, Awaited<ReturnType<typeof executeToolCall>>>();
          const streamedFileChangeCalls = new Set<string>();
          let wakeSteering!: () => void;
          let steeringWake = new Promise<void>((resolve) => { wakeSteering = resolve; });
          const unsubscribe = steeringQueue.subscribe(input.sessionId, () => wakeSteering());

          try {
            while ((nextIndex < toolCalls.length || active.size > 0)
              && !controller.signal.aborted) {
              if (steeringMessage === undefined) {
                steeringMessage = steeringQueue.takeNext(input.sessionId);
              }

              const startedInWave: ModelToolCall[] = [];
              while (steeringMessage === undefined
                && nextIndex < toolCalls.length
                && active.size < maxParallelToolCalls
                && !controller.signal.aborted) {
                steeringMessage = steeringQueue.takeNext(input.sessionId);
                if (steeringMessage !== undefined) break;

                const index = nextIndex++;
                if (active.has(index)) continue;
                const call = toolCalls[index]!;
                const result = (earlyToolResult(call) ?? executeToolCall(call))
                  .then((value) => ({ index, result: value }));
                active.set(index, result);
                if (!earlyToolStarts.has(call.id)) startedInWave.push(call);
              }
              for (const call of startedInWave) {
                yield {
                  type: "tool_start",
                  tool: call.name,
                  callId: call.id,
                  input: call.arguments,
                };
              }

              if (active.size === 0) break;

              if (steeringMessage !== undefined || controller.signal.aborted) {
                if (controller.signal.aborted) {
                  // Tool calls already received the abort signal. Do not keep the
                  // whole user turn locked while a plugin finishes its cleanup.
                  for (const pending of active.values()) void pending.catch(() => undefined);
                  active.clear();
                  break;
                }
                const remaining = await Promise.all(active.values());
                for (const item of remaining) {
                  settled.set(item.index, item.result);
                  const call = toolCalls[item.index]!;
                  for (const event of fileChangeEvents(call, item.result)) yield event;
                  if (item.result.fileChanges?.length) streamedFileChangeCalls.add(call.id);
                }
                active.clear();
                break;
              }

              const completionResult = await settleOrAbort(
                Promise.race([
                  ...active.values(),
                  steeringWake.then(() => undefined),
                ]),
                controller.signal,
              );
              if (completionResult.aborted) {
                for (const pending of active.values()) void pending.catch(() => undefined);
                active.clear();
                break;
              }
              const completion = completionResult.value;
              if (completion !== undefined) {
                active.delete(completion.index);
                settled.set(completion.index, completion.result);
                const call = toolCalls[completion.index]!;
                for (const event of fileChangeEvents(call, completion.result)) yield event;
                if (completion.result.fileChanges?.length) {
                  streamedFileChangeCalls.add(call.id);
                }
              }
              steeringWake = new Promise<void>((resolve) => { wakeSteering = resolve; });
              if (steeringMessage === undefined && !controller.signal.aborted) {
                steeringMessage = steeringQueue.takeNext(input.sessionId);
              }
            }
          } finally {
            unsubscribe();
          }

          if (active.size > 0) {
            if (controller.signal.aborted) {
              for (const pending of active.values()) void pending.catch(() => undefined);
              active.clear();
            } else {
              const remaining = await Promise.all(active.values());
              for (const item of remaining) {
                settled.set(item.index, item.result);
                const call = toolCalls[item.index]!;
                if (streamedFileChangeCalls.has(call.id)) continue;
                for (const event of fileChangeEvents(call, item.result)) yield event;
                if (item.result.fileChanges?.length) streamedFileChangeCalls.add(call.id);
              }
              active.clear();
            }
          }

          if (controller.signal.aborted) steeringMessage = undefined;
          for (const [index, call] of toolCalls.entries()) {
            const result = settled.get(index);
            if (result && !streamedFileChangeCalls.has(call.id)) {
              for (const event of fileChangeEvents(call, result)) yield event;
            }
            yield* await appendToolResult(call, result ?? (controller.signal.aborted
              ? abortedToolResult()
              : {
                  content: "Tool call skipped because new steering input arrived before execution.",
                  isError: true,
                }), result !== undefined);
            if (result) {
              const usage = "usage" in result ? result.usage : undefined;
              const requests = "billing" in result ? result.billing?.requests : undefined;
              if (usage || requests) {
                const source = call.name === "web_search" ? "web_search" : "tool";
                await persistUsage(
                  usage ?? { inputTokens: 0, outputTokens: 0 },
                  source,
                  call.id,
                  request.model ?? runtime.model.id,
                  call.name,
                  requests,
                );
                if (usage) yield { type: "usage", ...usage };
              }
            }
          }

          if (steeringMessage !== undefined && !controller.signal.aborted) {
            await appendSteer(steeringMessage);
            yield { type: "steer_delivered", ...(steeringMessage.id ? { queueId: steeringMessage.id } : {}), text: steeringMessage.message };
            steeredAtToolBoundary = true;
          }
        } else {
          for (const [index, call] of toolCalls.entries()) {
            if (controller.signal.aborted) {
              yield* await appendToolResult(call, abortedToolResult(), false);
              continue;
            }

            const queuedBeforeStart = steeringQueue.takeNext(input.sessionId);
            if (queuedBeforeStart !== undefined) {
              for (const pendingCall of toolCalls.slice(index)) {
                const earlyResult = earlyToolResult(pendingCall);
                if (earlyResult) {
                  const result = await earlyResult;
                  for (const event of fileChangeEvents(pendingCall, result)) yield event;
                  yield* await appendToolResult(pendingCall, result);
                } else {
                  yield* await appendToolResult(pendingCall, {
                    content: "Tool call skipped because new steering input arrived before execution.",
                    isError: true,
                  }, false);
                }
              }
              await appendSteer(queuedBeforeStart);
              yield { type: "steer_delivered", ...(queuedBeforeStart.id ? { queueId: queuedBeforeStart.id } : {}), text: queuedBeforeStart.message };
              steeredAtToolBoundary = true;
              break;
            }

            const earlyResult = earlyToolResult(call);
            const resultPromise = earlyResult ?? executeToolCall(call);
            if (!earlyToolStarts.has(call.id)) {
              yield {
                type: "tool_start",
                tool: call.name,
                callId: call.id,
                input: call.arguments,
              };
            }
            const settledResult = await settleOrAbort(resultPromise, controller.signal);
            if (settledResult.aborted) {
              for (const pendingCall of toolCalls.slice(index)) {
                yield* await appendToolResult(pendingCall, abortedToolResult(), false);
              }
              break;
            }
            const result = settledResult.value;
            for (const event of fileChangeEvents(call, result)) yield event;
            yield* await appendToolResult(call, result);
            const usage = "usage" in result ? result.usage : undefined;
            const requests = "billing" in result ? result.billing?.requests : undefined;
            if (usage || requests) {
              const source = call.name === "web_search" ? "web_search" : "tool";
              await persistUsage(
                usage ?? { inputTokens: 0, outputTokens: 0 },
                source,
                call.id,
                request.model ?? runtime.model.id,
                call.name,
                requests,
              );
              if (usage) yield { type: "usage", ...usage };
            }
            if (!result.isError && canChangeWorkspace(runtime, call.name)) {
              fileMentionContextNeedsRefresh = true;
            }

            const queuedAfterTool = controller.signal.aborted
              ? undefined
              : steeringQueue.takeNext(input.sessionId);
            if (queuedAfterTool !== undefined) {
              for (const event of await appendSkippedToolCalls(toolCalls.slice(index + 1))) yield event;
              await appendSteer(queuedAfterTool);
              yield { type: "steer_delivered", ...(queuedAfterTool.id ? { queueId: queuedAfterTool.id } : {}), text: queuedAfterTool.message };
              steeredAtToolBoundary = true;
              break;
            }
          }
        }

        if (steeredAtToolBoundary) continue;
        await startCompactionWarmup(request, reportedUsage);
      }
      if (!completed && maxIterations > 0) {
        throw new Error(`Agent reached its ${maxIterations}-iteration limit.`);
      }
    } catch (error) {
      try {
        await recoverActivePartial();
      } catch {
        // Partial-output recovery must not replace the original run error.
      }
      yield { type: "error", error: error instanceof Error ? error : new Error(String(error)) };
    } finally {
      if (learningTurnIndex > 0 && savedContextEnabled() && context.has(LearningServiceToken)) {
        await context.get(LearningServiceToken).endTurn({
          sessionId: input.sessionId,
          turnIndex: learningTurnIndex,
          status: controller.signal.aborted
            ? "aborted"
            : completed ? "completed" : "error",
          trace: learningTrace,
          recalledIds: [...recalledGuidelines.keys()],
          holdout: learningHoldout,
        }).catch(() => undefined);
      }
      input.signal?.removeEventListener("abort", forwardAbort);
      activeRuns.delete(runId);
      activeSessions.delete(input.sessionId);
      steeringQueue.finish(input.sessionId);
      release();
    }
  }

  context.provide(AgentLoopToken, loop);
  return () => loop.dispose();
});
