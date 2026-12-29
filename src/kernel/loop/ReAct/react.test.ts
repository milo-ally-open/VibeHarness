import { expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentLoopToken,
  ModelFallbackPolicyToken,
  ModelProviderToken,
  SessionStoreToken,
  ToolCatalogToken,
  createContextWindow,
  createRuntime,
  createSessionStore,
  createToolCatalog,
  definePlugin,
  defineTool,
  type AgentRuntime,
  type ConversationMessage,
  type ModelProvider,
  type ModelRequest,
  type ModelToolCall,
  type ToolExecutionContext,
  type ToolResult,
  type Usage,
} from "@vibeharness/sdk";
import { ProviderError } from "@vibeharness/model";
import { z } from "zod";
import { reactLoop } from "../module.js";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { ensureSessionModeContext, isSessionModeContextNote } from "../../context/Sessions/sessionModeContext.js";
import {
  createSessionUsageAnchor,
  readPersistentSessionUsage,
  writePersistentSessionGoal,
} from "../../context/Sessions/sessions.js";
import {
  DeepSeekModelToken,
  type DeepSeekModelProvider,
} from "../../providers/DeepSeek/deepSeek.js";
import { appendQueuedPrompt, readQueuedPrompts } from "../../context/Turns/turnJournal.js";
import { readPartialResponse } from "../../context/Turns/partialResponse.js";
import { SteeringQueueToken, type SteeringQueue } from "./react.js";
import { WorkspaceInstructionProviderToken } from "../../context/Instructions/module.js";
import { createWorkspaceInstructionLoader } from "../../context/Instructions/instructions.js";
import { cacheDiagnostics, CacheDiagnosticsToken } from "../../context/Cache/cacheDiagnostics.js";
import {
  MemoryExtractionServiceToken,
  MemorySettingsServiceToken,
  memoryExtraction,
  memorySettings,
  type MemoryExtractionService,
} from "../../context/Memory/module.js";
import {
  LearningServiceToken,
  type LearningService,
} from "../../context/Learning/module.js";
import { workflowSessions } from "../../architecture/Workflow/workflowSessions.js";
import { createWorkflowSeed, saveWorkflowDocument } from "../../architecture/module.js";
import { compactionPolicy } from "../../context/Window/window.js";
import { PromptTooLargeError } from "../../context/Window/tokenBudget.js";
import { recordRead } from "../../context/ReadState/readState.js";
import {
  createSubagentToolPolicy,
  SubagentToolPolicyToken,
  type SubagentToolPolicy,
} from "../../subagents/Runner/toolPolicy.js";
import {
  learningRootFor,
  readLedger,
  writeGuidelines,
} from "../../context/Learning/store.js";
import type { GuidelinesFile } from "../../context/Learning/types.js";

type ToolRun = (
  name: string,
  args?: unknown,
  context?: ToolExecutionContext,
) => Promise<string | ToolResult | void>;

async function createLoopRuntime(
  calls: readonly ModelToolCall[],
  runTool: ToolRun,
  firstResponseGate?: Promise<void>,
  workspaceInstructions?: string,
  onInstructions?: (instructions: string | undefined) => void,
  memoryWorkspace?: string,
  workflowWorkspace?: string,
  subagentPolicy?: SubagentToolPolicy,
  onTools?: (
    tools: readonly { readonly name: string }[],
    model?: string,
  ) => void,
  workspaceRoot?: string,
  onMessages?: (messages: readonly { readonly role: string; readonly content: string }[]) => void,
  batches?: readonly (readonly ModelToolCall[])[],
  onMetadata?: (metadata: Readonly<Record<string, unknown>> | undefined) => void,
  reportedUsage?: Usage,
  options: {
    readonly sessionDirectory?: string;
    readonly partialFailureText?: string;
    readonly requiredArgumentTools?: ReadonlySet<string>;
    readonly unavailableTools?: ReadonlySet<string>;
    readonly extraTools?: readonly ModelToolCall[];
    readonly batches?: readonly (readonly ModelToolCall[])[];
    readonly deepSeekSearchAvailable?: boolean;
    readonly modelContextWindow?: number;
    readonly compactionWarmup?: boolean;
    readonly onCompactionWarmup?: () => void;
    readonly learningWorkspaceRoot?: string;
    readonly savedContextEnabled?: boolean;
    readonly learningService?: LearningService;
    readonly memoryExtractionService?: MemoryExtractionService;
    readonly workspaceInstructionLoader?: () => Promise<string | undefined>;
    readonly toolCallDeltas?: readonly {
      readonly id: string;
      readonly name: string;
      readonly argumentsDelta: string;
    }[];
    readonly toolCallDeltaGate?: Promise<void>;
    readonly onToolCallDeltasDelivered?: () => void;
    readonly readyToolCalls?: readonly {
      readonly id: string;
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }[];
    readonly onToolCallReadyDelivered?: () => void;
    readonly toolCallCompleteGate?: Promise<void>;
    readonly reasoningDeltas?: readonly string[];
  } = {},
): Promise<AgentRuntime> {
  let generatedFinalAnswer = false;
  let emittedReasoning = false;
  let nextBatch = 0;
  const toolBatches = options.batches ?? batches ?? (calls.length ? [calls] : []);
  const model: ModelProvider = {
    id: "react-loop-test-model",
    async listModels() {
      return [{
        id: "test-model",
        displayName: "Test model",
        provider: this.id,
        supportsTools: true,
        ...(options.modelContextWindow === undefined
          ? {}
          : { contextWindow: options.modelContextWindow }),
      }];
    },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: "Test model",
        provider: this.id,
        supportsTools: true,
        ...(options.modelContextWindow === undefined
          ? {}
          : { contextWindow: options.modelContextWindow }),
      };
    },
    async *generate(request) {
      if (!emittedReasoning && options.reasoningDeltas?.length) {
        emittedReasoning = true;
        for (const text of options.reasoningDeltas) {
          yield { type: "reasoning_delta", text };
        }
      }
      if (!request.tools && request.instructions?.includes("concise handoff summary")) {
        options.onCompactionWarmup?.();
      }
      onInstructions?.(request.instructions);
      onTools?.(request.tools ?? [], request.model);
      onMessages?.(request.messages);
      onMetadata?.(request.metadata);
      if (request.metadata?.purpose === "memory-extraction") {
        yield { type: "text_delta", text: "{\"ops\":[]}" };
        yield { type: "done", stopReason: "end_turn" };
        return;
      }
      if (reportedUsage) yield { type: "usage", ...reportedUsage };
      if (options.partialFailureText && !generatedFinalAnswer) {
        generatedFinalAnswer = true;
        yield { type: "text_delta", text: options.partialFailureText };
        throw new Error("Provider failed after partial output.");
      }
      if (toolBatches.length === 0 && !generatedFinalAnswer) {
        generatedFinalAnswer = true;
        yield { type: "text_delta", text: "Initial response." };
        await firstResponseGate;
        yield { type: "done", stopReason: "end_turn" };
        return;
      }
      const batch = toolBatches[nextBatch++];
      if (!batch) {
        yield { type: "text_delta", text: "Finished." };
        yield { type: "done", stopReason: "end_turn" };
        return;
      }

      for (const delta of options.toolCallDeltas ?? []) {
        yield { type: "tool_call_delta", ...delta };
      }
      options.onToolCallDeltasDelivered?.();
      await options.toolCallDeltaGate;
      for (const call of options.readyToolCalls ?? []) {
        yield { type: "tool_call_ready", ...call };
        options.onToolCallReadyDelivered?.();
      }
      await options.toolCallCompleteGate;
      for (const call of batch) {
        yield { type: "tool_call", ...call };
      }
      yield { type: "done", stopReason: "tool_use" };
    },
  };

  const toolsPlugin = definePlugin({
    name: "react-loop-test.tools",
    version: "1",
    inject: [ToolCatalogToken],
  }, (context) => {
    const catalog = context.get(ToolCatalogToken);
    const uniqueTools = [...new Map(
      [...toolBatches.flatMap((batch) => batch), ...(options.extraTools ?? [])].map((call) => [call.name, call]),
    ).values()].filter((call) => !options.unavailableTools?.has(call.name));
    const registrations = uniqueTools.map((call) => {
      const tool = defineTool({
        definition: {
          name: call.name,
          description: `Test tool ${call.name}.`,
          inputSchema: options.requiredArgumentTools?.has(call.name)
            ? z.object({ path: z.string() }).strict()
            : z.object({}).passthrough(),
          readOnly: call.name !== "write",
          parallelSafe: call.name !== "write",
        },
        execute: async (args, execution) => {
          const result = await runTool(call.name, args, execution);
          if (result !== null && typeof result === "object") return result;
          return { content: result ?? call.name };
        },
      });

      return catalog.register(tool, {
        pluginName: context.plugin.name,
        instanceId: context.plugin.instanceId,
        isActive: () => context.isActive,
      });
    });

    return () => {
      for (const registration of registrations) registration.dispose();
    };
  });

  return createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "react-loop-test.catalog", version: "1" }) },
      { plugin: createSessionStore({ name: "react-loop-test.sessions", version: "1" }) },
      {
        plugin: createContextWindow({ name: "react-loop-test.context", version: "1" }),
        config: { maxMessages: 80 },
      },
      { plugin: cacheDiagnostics },
      ...(options.savedContextEnabled === undefined ? [] : [{
        plugin: memorySettings,
        config: { enabled: options.savedContextEnabled, autoExtract: true },
      }]),
      ...(options.compactionWarmup ? [{
        plugin: compactionPolicy,
        config: { maxContextTokens: 1_024, thresholdRatio: 0.9, warmupRatio: 0.8 },
      }] : []),
      {
        plugin: definePlugin({
          name: "react-loop-test.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, model);
        }),
      },
      { plugin: toolsPlugin },
      ...(workspaceInstructions === undefined
        && workspaceRoot === undefined
        && options.learningWorkspaceRoot === undefined ? [] : [{
        plugin: definePlugin({
          name: "react-loop-test.workspace-instructions",
          version: "1",
          provides: [WorkspaceInstructionProviderToken],
        }, (context) => {
          context.provide(WorkspaceInstructionProviderToken, {
            ...((options.learningWorkspaceRoot ?? workspaceRoot) === undefined
              ? {}
              : { workspaceRoot: options.learningWorkspaceRoot ?? workspaceRoot }),
            load: options.workspaceInstructionLoader
              ?? (async () => workspaceInstructions),
          });
        }),
      }]),
      ...(memoryWorkspace === undefined ? [] : [{
        plugin: memoryExtraction,
        config: { workspaceRoot: memoryWorkspace },
      }]),
      ...(options.memoryExtractionService === undefined ? [] : [{
        plugin: definePlugin({
          name: "react-loop-test.memory-extraction",
          version: "1",
          provides: [MemoryExtractionServiceToken],
        }, (context) => {
          context.provide(MemoryExtractionServiceToken, options.memoryExtractionService!);
        }),
      }]),
      ...(workflowWorkspace === undefined ? [] : [{
        plugin: workflowSessions,
        config: { workspaceRoot: workflowWorkspace },
      }]),
      ...(subagentPolicy === undefined ? [] : [{ plugin: definePlugin({
        name: "react-loop-test.subagent-tool-policy",
        version: "1",
        provides: [SubagentToolPolicyToken],
      }, (context) => {
        context.provide(SubagentToolPolicyToken, subagentPolicy);
      }) }]),
      ...(options.sessionDirectory === undefined ? [] : [{ plugin: definePlugin({
        name: "react-loop-test.session-directory",
        version: "1",
        provides: [SessionDirectoryToken],
      }, (context) => {
        context.provide(SessionDirectoryToken, options.sessionDirectory!);
      }) }]),
      ...(options.learningService === undefined ? [] : [{ plugin: definePlugin({
        name: "react-loop-test.learning-service",
        version: "1",
        provides: [LearningServiceToken],
      }, (context) => {
        context.provide(LearningServiceToken, options.learningService!);
      }) }]),
      ...(options.deepSeekSearchAvailable === undefined ? [] : [{ plugin: definePlugin({
        name: "react-loop-test.deepseek-search-provider",
        version: "1",
        provides: [DeepSeekModelToken],
      }, (context) => {
        context.provide(DeepSeekModelToken, {
          supportsWebSearch: () => options.deepSeekSearchAvailable!,
        } as DeepSeekModelProvider);
      }) }]),
      { plugin: reactLoop, config: {} },
    ],
  });
}

async function createInstructionRefreshRuntime(input: {
  readonly workspace: string;
  readonly calls: readonly ModelToolCall[];
  readonly batches: readonly (readonly ModelToolCall[])[];
  readonly runTool: ToolRun;
  readonly onInstructions: (instructions: string | undefined) => void;
  readonly loadInstructions: () => Promise<string | undefined>;
}): Promise<AgentRuntime> {
  return createLoopRuntime(
    input.calls,
    input.runTool,
    undefined,
    undefined,
    input.onInstructions,
    undefined,
    undefined,
    undefined,
    undefined,
    input.workspace,
    undefined,
    input.batches,
    undefined,
    undefined,
    { workspaceInstructionLoader: input.loadInstructions },
  );
}

it("does not persist a user prompt when cancellation arrives before model execution", async () => {
  const runtime = await createLoopRuntime([], async () => undefined);
  const sessionId = "react-loop-pre-cancelled-session";
  const controller = new AbortController();
  controller.abort(new DOMException("Cancelled before model execution.", "AbortError"));
  const events = [];
  try {
    for await (const event of runtime.run({
      sessionId,
      runId: "react-loop-pre-cancelled-run",
      message: "This run is cancelled before model execution.",
      signal: controller.signal,
    })) events.push(event);

    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    expect(session.messages).toEqual([]);
    expect(events.some((event) => event.type === "error"
      && event.error instanceof DOMException
      && event.error.name === "AbortError")).toBe(true);
  } finally {
    await runtime.dispose();
  }
});

it("adds workspace guidance to the instructions passed to the model", async () => {
  let instructions: string | undefined;
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    "Follow this workspace rule.",
    (value) => { instructions = value; },
  );

  try {
    await runTurn(runtime);
    expect(instructions).toContain("Follow this workspace rule.");
    expect(instructions).toContain("You are a coding agent.");
  } finally {
    await runtime.dispose();
  }
});

it("reloads edited workspace instructions before the next model request", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-instruction-refresh-"));
  const homeDirectory = join(workspace, "home");
  await mkdir(homeDirectory);
  const instructionFile = join(workspace, "AGENTS.md");
  await writeFile(instructionFile, "Use the original workspace rule.");
  const instructions: Array<string | undefined> = [];
  const runtime = await createInstructionRefreshRuntime({
    workspace,
    calls: [],
    runTool: async (name) => {
      if (name === "write") {
        await writeFile(instructionFile, "Use the updated workspace rule instead.");
      }
      return name;
    },
    onInstructions: (value) => instructions.push(value),
    batches: [[
      { id: "write-guidance", name: "write", arguments: {} },
    ], [
      { id: "continue", name: "observe", arguments: {} },
    ]],
    loadInstructions: createWorkspaceInstructionLoader(workspace, homeDirectory),
  });

  try {
    await runTurn(runtime);
    expect(instructions[0]).toContain("Use the original workspace rule.");
    expect(instructions[1]).toContain("Use the updated workspace rule instead.");
    expect(instructions[1]).not.toContain("Use the original workspace rule.");
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("recalls project guidance after a matching tool command and error", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-recall-"));
  const instructionsHistory: string[] = [];
  const guidelines: GuidelinesFile = {
    version: 1,
    updatedAt: "",
    items: [{
      id: "bun-check-recovery",
      text: "After this check fails, inspect its exact output before choosing a fix.",
      trigger: { command: "bun run check:types" },
      status: "tentative",
      confidence: 0.6,
      created: "2026-12-13",
    }],
  };
  await writeGuidelines(learningRootFor("project", workspace), guidelines);

  const runtime = await createLoopRuntime(
    [{
      id: "failed-check",
      name: "exec",
      arguments: { command: "bun run check:types" },
    }],
    async () => ({
      content: "command not found: bun run check:types",
      isError: true,
    }),
    undefined,
    undefined,
    (instructions) => { instructionsHistory.push(instructions ?? ""); },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { learningWorkspaceRoot: workspace },
  );

  try {
    await runTurn(runtime);
    expect(instructionsHistory).toHaveLength(2);
    expect(instructionsHistory[0]).not.toContain("After this check fails");
    expect(instructionsHistory[1]).toContain("After this check fails");
    const ledger = await readLedger(learningRootFor("project", workspace));
    expect(ledger.perAdaptation["project:guideline:bun-check-recovery"]?.applied)
      .toBe(1);
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("does not recall or record learned guidance when saved context is disabled", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-learning-disabled-"));
  const instructionsHistory: string[] = [];
  await writeGuidelines(learningRootFor("project", workspace), {
    version: 1,
    updatedAt: "",
    items: [{
      id: "private-guidance",
      text: "Previously learned private guidance.",
      trigger: { keyword: "requested tools" },
      status: "active",
      confidence: 0.9,
      created: "2026-12-13",
    }],
  });
  const runtime = await createLoopRuntime(
    [], async () => undefined, undefined, undefined,
    (instructions) => { instructionsHistory.push(instructions ?? ""); },
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined,
    { learningWorkspaceRoot: workspace, savedContextEnabled: false },
  );
  try {
    await runTurn(runtime);
    expect(instructionsHistory.join("\n")).not.toContain("Previously learned private guidance.");
    expect((await readLedger(learningRootFor("project", workspace))).perAdaptation).toEqual({});
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("rebuilds the request when saved context is disabled during preparation", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-context-toggle-"));
  const instructionsHistory: Array<string | undefined> = [];
  let runtime: AgentRuntime;
  let firstLoad = true;
  runtime = await createLoopRuntime(
    [], async () => undefined, undefined, undefined,
    (instructions) => { instructionsHistory.push(instructions); },
    undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined,
    {
      learningWorkspaceRoot: workspace,
      savedContextEnabled: true,
      workspaceInstructionLoader: async () => {
        if (firstLoad) {
          firstLoad = false;
          runtime.get(MemorySettingsServiceToken).setSettings({ enabled: false, autoExtract: false });
          return "Previously loaded private context.";
        }
        return "Saved context is disabled.";
      },
    },
  );
  try {
    await runTurn(runtime);
    expect(instructionsHistory.join("\n")).not.toContain("Previously loaded private context.");
    expect(instructionsHistory.join("\n")).toContain("Saved context is disabled.");
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("does not trigger automatic background learning after a completed turn", async () => {
  let learningStarted = false;
  let endedTurnStatus: "completed" | "error" | "aborted" | undefined;
  const learningService: LearningService = {
    isEnabled() { return false; },
    setEnabled() {},
    async snapshot() {
      return {
        enabled: false,
        profile: [],
        guidelines: [],
        skills: [],
        ledger: {},
        journal: [],
        dailyCalls: { date: "", count: 0 },
      };
    },
    async consolidate() { return undefined; },
    async manageSkill() { return false; },
    async clear() { return { cleared: [] }; },
    async beginTurn() {
      return { turnIndex: 1, holdout: false };
    },
    async endTurn(input) {
      endedTurnStatus = input.status;
    },
    async afterTurn() {
      learningStarted = true;
      return undefined;
    },
  };
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { learningService },
  );

  try {
    const events = [];
    for await (const event of runtime.run({
      sessionId: "react-loop-test-session",
      message: "Remember that this turn completed.",
    })) {
      events.push(event);
    }
    expect(events).toContainEqual(expect.objectContaining({ type: "done" }));
    expect(learningStarted).toBe(false);
    expect(endedTurnStatus).toBe("completed");
  } finally {
    await runtime.dispose();
  }
});

it("forwards session and turn metadata to the model provider", async () => {
  let metadata: Readonly<Record<string, unknown>> | undefined;
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (value) => { metadata = value; },
  );

  try {
    await runTurn(runtime);
    expect(metadata).toMatchObject({
      sessionId: "react-loop-test-session",
      iteration: 1,
    });
    expect(metadata?.runId).toBeString();
  } finally {
    await runtime.dispose();
  }
});

it("clamps model output to the estimated remaining context window", async () => {
  let request: ModelRequest | undefined;
  let generateCalls = 0;
  const model: ModelProvider = {
    id: "react-output-budget-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: this.id,
        contextWindow: 8_000,
        maxOutputTokens: 8_192,
      };
    },
    async *generate(value) {
      generateCalls += 1;
      request = value;
      yield { type: "text_delta", text: "Done." };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      {
        plugin: definePlugin({
          name: "react-output-budget-test.model",
          version: "1",
          provides: [ModelProviderToken],
        }, (context) => {
          context.provide(ModelProviderToken, model);
        }),
      },
      { plugin: createToolCatalog({ name: "react-output-budget-test.tools", version: "1" }) },
      { plugin: createSessionStore({ name: "react-output-budget-test.sessions", version: "1" }) },
      {
        plugin: createContextWindow({
          name: "react-output-budget-test.context",
          version: "1",
        }),
        config: {},
      },
      { plugin: reactLoop, config: {} },
    ],
  });

  try {
    for await (const _event of runtime.run({
      sessionId: "react-output-budget-session",
      message: "x".repeat(18_000),
      model: "test-model",
    })) {
      // Consume the model turn and inspect the request boundary.
    }

    expect(request?.maxOutputTokens).toBeGreaterThan(256);
    expect(request?.maxOutputTokens).toBeLessThan(8_192);

    const overflowEvents = [];
    for await (const event of runtime.run({
      sessionId: "react-output-budget-session",
      message: "y".repeat(100_000),
      model: "test-model",
    })) {
      overflowEvents.push(event);
    }

    expect(overflowEvents.find((event) => event.type === "error")?.error)
      .toBeInstanceOf(PromptTooLargeError);
    expect(generateCalls).toBe(1);
  } finally {
    await runtime.dispose();
  }
});

it("only advertises web_search when the selected provider has a configured search backend", async () => {
  const toolsWithoutSearch: string[][] = [];
  const unavailableRuntime = await createLoopRuntime(
    [{ id: "search", name: "web_search", arguments: { query: "query" } }],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (tools) => toolsWithoutSearch.push(tools.map((tool) => tool.name)),
  );
  try {
    await runTurn(unavailableRuntime);
    expect(toolsWithoutSearch[0]).not.toContain("web_search");
  } finally {
    await unavailableRuntime.dispose();
  }

  const toolsWithSearch: string[][] = [];
  let generatedModel: string | undefined;
  let executedContext: ToolExecutionContext | undefined;
  let executedModel: string | undefined;
  const availableRuntime = await createLoopRuntime(
    [{ id: "search", name: "web_search", arguments: { query: "query" } }],
    async (_name, _args, execution) => {
      executedContext = execution;
      executedModel = execution?.model;
      return {
        content: "searched",
        usage: { inputTokens: 12, outputTokens: 4 },
      };
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (tools, model) => {
      toolsWithSearch.push(tools.map((tool) => tool.name));
      generatedModel = model;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { deepSeekSearchAvailable: true },
  );
  try {
    const events = await runTurn(availableRuntime, "deepseek/deepseek-flash");
    expect(toolsWithSearch[0]).toContain("web_search");
    expect(generatedModel).toBe("deepseek/deepseek-flash");
    expect(executedContext).toBeDefined();
    expect(executedModel).toBe("deepseek/deepseek-flash");
    expect(events).toContainEqual(expect.objectContaining({
      type: "usage",
      inputTokens: 12,
      outputTokens: 4,
    }));
  } finally {
    await availableRuntime.dispose();
  }
});

it("persists provider usage for model calls and web search tools", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-react-usage-"));
  const runtime = await createLoopRuntime(
    [{ id: "search-call", name: "web_search", arguments: { query: "query" } }],
    async () => ({
      content: "Search results",
      usage: { inputTokens: 9, outputTokens: 3 },
      billing: { requests: 1 },
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { inputTokens: 24, outputTokens: 6, cacheReadTokens: 10 },
    {
      sessionDirectory: directory,
      deepSeekSearchAvailable: true,
      modelContextWindow: 128_000,
    },
  );

  try {
    await runTurn(runtime, "deepseek/deepseek-flash");
    const usage = await readPersistentSessionUsage(directory, "react-loop-test-session");
    expect(usage).toHaveLength(3);
    expect(usage.filter((entry) => entry.source === "chat").some(
      (entry) => typeof entry.tokensPerSecond === "number" && entry.tokensPerSecond > 0,
    )).toBe(true);
    expect(usage).toContainEqual(expect.objectContaining({
      source: "chat",
      inputTokens: 24,
      cacheReadTokens: 10,
      contextWindow: 128_000,
      providerId: "react-loop-test-model",
      model: "deepseek/deepseek-flash",
    }));
    const session = await runtime.get(SessionStoreToken).getOrCreate("react-loop-test-session");
    const latestChat = usage.filter((entry) => entry.source === "chat").at(-1);
    expect(latestChat).toMatchObject(createSessionUsageAnchor(session.messages));
    expect(usage).toContainEqual(expect.objectContaining({
      source: "web_search",
      inputTokens: 9,
      outputTokens: 3,
      roundId: "search-call",
      toolName: "web_search",
      requests: 1,
    }));
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it("persists user image attachments on the session message", async () => {
  const image = { mimeType: "image/png", data: "aGVsbG8=" };
  const runtime = await createLoopRuntime([], async () => undefined);

  try {
    await runTurn(runtime, undefined, [image]);
    const session = await runtime.get(SessionStoreToken)
      .getOrCreate("react-loop-test-session");
    expect(session.messages[0]).toMatchObject({
      role: "user",
      images: [image],
    });
  } finally {
    await runtime.dispose();
  }
});

it("keeps tool image attachments in session history and the live event", async () => {
  const image = { mimeType: "image/png", data: "aGVsbG8=" };
  const runtime = await createLoopRuntime(
    [{ id: "screenshot-call", name: "browser_screenshot", arguments: {} }],
    async () => ({ content: "Screenshot captured.", images: [image] }),
  );

  try {
    const events = await runTurn(runtime);
    const session = await runtime.get(SessionStoreToken)
      .getOrCreate("react-loop-test-session");
    const toolMessage = session.messages.find((message) => message.role === "tool");
    const toolEvent = events.find((event) => event.type === "tool_result");

    expect(toolMessage?.images).toEqual([image]);
    expect(toolEvent).toMatchObject({
      type: "tool_result",
      input: {},
      images: [image],
    });
  } finally {
    await runtime.dispose();
  }
});

it("streams file changes with the originating tool call identity", async () => {
  const runtime = await createLoopRuntime(
    [{ id: "edit-call", name: "edit", arguments: { path: "src/main.ts" } }],
    async () => ({
      content: "Updated src/main.ts.",
      fileChanges: [{
        path: "src/main.ts",
        operation: "edit_file",
        added: 2,
        removed: 1,
      }],
    }),
  );

  try {
    const events = await runTurn(runtime);
    const changeIndex = events.findIndex((event) => event.type === "file_changed");
    const resultIndex = events.findIndex((event) => event.type === "tool_result");
    expect(changeIndex).toBeGreaterThanOrEqual(0);
    expect(changeIndex).toBeLessThan(resultIndex);
    expect(events[changeIndex]).toMatchObject({
      type: "file_changed",
      callId: "edit-call",
      path: "src/main.ts",
      operation: "edit_file",
      added: 2,
      removed: 1,
    });
  } finally {
    await runtime.dispose();
  }
});

it("nudges for a checklist on the next model request after a workspace mutation", async () => {
  const requests: Array<readonly { readonly role: string; readonly content: string }[]> = [];
  const write = { id: "plan-freshness-write", name: "write", arguments: {} };
  const runtime = await createLoopRuntime(
    [write],
    async () => ({
      content: "Updated src/main.ts.",
      fileChanges: [{ path: "src/main.ts", operation: "write_file" as const }],
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (messages) => { requests.push(messages); },
    [[write]],
  );

  try {
    const events = await runTurn(runtime, undefined, undefined, undefined, "plan-freshness-session");
    expect(requests).toHaveLength(2);
    expect(requests[0]?.some((message) => message.content.includes("no checklist exists yet")))
      .toBe(false);
    expect(requests[1]?.at(-1)).toMatchObject({
      role: "user",
      content: expect.stringContaining("[plan] This turn changed workspace files"),
    });
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("done");
  } finally {
    await runtime.dispose();
  }
});

it("gates one final reply until an open checklist is reconciled after file changes", async () => {
  const requests: Array<readonly { readonly role: string; readonly content: string }[]> = [];
  const initialPlan = {
    id: "plan-open",
    name: "update_plan",
    arguments: { steps: [{ title: "Implement", status: "in_progress" }] },
  };
  const write = { id: "plan-gate-write", name: "write", arguments: {} };
  const closePlan = {
    id: "plan-close",
    name: "update_plan",
    arguments: { steps: [{ title: "Implement", status: "completed" }] },
  };
  const runtime = await createLoopRuntime(
    [initialPlan, write, closePlan],
    async (name) => name === "write"
      ? {
          content: "Updated src/main.ts.",
          fileChanges: [{ path: "src/main.ts", operation: "write_file" as const }],
        }
      : { content: "Plan updated." },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (messages) => { requests.push(messages); },
    [[initialPlan], [write], [], [closePlan]],
  );

  try {
    const events = await runTurn(runtime, undefined, undefined, undefined, "plan-end-gate-session");
    expect(requests).toHaveLength(5);
    expect(requests[3]?.at(-1)).toMatchObject({
      role: "user",
      content: expect.stringContaining("[plan] This turn changed files"),
    });
    expect(events.filter((event) => event.type === "text_delta")).toHaveLength(1);
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
    const planEvents = events.filter((event) => event.type === "plan_updated");
    expect(planEvents).toHaveLength(2);
    expect(planEvents[0]).toMatchObject({
      type: "plan_updated",
      sessionId: "plan-end-gate-session",
      callId: "plan-open",
      steps: [{ title: "Implement", status: "in_progress" }],
    });
    expect(planEvents[1]).toMatchObject({
      type: "plan_updated",
      sessionId: "plan-end-gate-session",
      callId: "plan-close",
      steps: [{ title: "Implement", status: "completed" }],
    });
    expect(events.findIndex((event) => event.type === "plan_updated"))
      .toBeGreaterThan(events.findIndex((event) => event.type === "tool_result" && event.callId === "plan-open"));
    expect(events.at(-1)?.type).toBe("done");
  } finally {
    await runtime.dispose();
  }
});

it("starts compaction warmup after the completed ReAct transcript reaches its usage threshold", async () => {
  let warmupRequested = false;
  const runtime = await createLoopRuntime(
    [{ id: "read-call", name: "read", arguments: {} }],
    async () => "A bounded tool result.",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { inputTokens: 850, outputTokens: 30 },
    {
      compactionWarmup: true,
      onCompactionWarmup: () => { warmupRequested = true; },
    },
  );

  try {
    await runTurn(runtime);
    expect(warmupRequested).toBe(true);
    const session = await runtime.get(SessionStoreToken)
      .getOrCreate("react-loop-test-session");
    expect(session.messages.map((message) => message.role)).toEqual([
      "user",
      "developer",
      "assistant",
      "tool",
      "assistant",
    ]);
  } finally {
    await runtime.dispose();
  }
});

it("records provider cache observations against stable prepared prompts", async () => {
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      inputTokens: 80,
      outputTokens: 4,
      cacheReadTokens: 0,
      cacheWriteTokens: 20,
    },
  );

  try {
    for (const runId of ["cache-first", "cache-second"]) {
      for await (const _event of runtime.run({
        sessionId: "react-loop-cache-session",
        runId,
        message: "Continue the task.",
      })) {}
    }

    const diagnostics = runtime.get(CacheDiagnosticsToken);
    expect(diagnostics.getRun("cache-first")?.latest).toMatchObject({
      state: "cold",
      reason: "first_request",
    });
    expect(diagnostics.getRun("cache-second")?.latest).toMatchObject({
      state: "no_hit",
      reason: "cache_write_without_readback",
      hadSamePrefixBefore: true,
    });
    expect(diagnostics.getRun("cache-second")?.hitRate).toBe(0);
  } finally {
    await runtime.dispose();
  }
});

it("returns actionable schema feedback to the model after invalid tool arguments", async () => {
  const requests: Array<readonly { readonly role: string; readonly content: string }[]> = [];
  const runtime = await createLoopRuntime(
    [{ id: "invalid-read", name: "read", arguments: {} }],
    async () => "should not execute",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (messages) => requests.push(messages),
    undefined,
    undefined,
    undefined,
    { requiredArgumentTools: new Set(["read"]) },
  );

  try {
    for await (const _event of runtime.run({
      sessionId: "react-tool-feedback-invalid-session",
      message: "Read the source file.",
    })) {}

    const session = await runtime.get(SessionStoreToken)
      .getOrCreate("react-tool-feedback-invalid-session");
    const rejection = session.messages.find((message) => message.role === "tool");

    expect(rejection?.content).toContain("Tool call rejected (invalid_arguments).");
    expect(rejection?.content).toContain("matching the input schema");
    expect(requests.at(-1)?.some((message) => message.content.includes("Tool call rejected (invalid_arguments).")))
      .toBe(true);
    expect(requests.at(-1)?.some((message) => message.content.includes("Arguments received: {}")))
      .toBe(true);
  } finally {
    await runtime.dispose();
  }
});

it("returns the current tool surface when the model calls an unavailable tool", async () => {
  const call = { id: "missing-tool", name: "browser_click", arguments: { selector: "#save" } };
  const runtime = await createLoopRuntime(
    [call],
    async () => "should not execute",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      unavailableTools: new Set([call.name]),
      batches: [[call], [{ id: "available-read", name: "read", arguments: {} }]],
    },
  );

  try {
    for await (const _event of runtime.run({
      sessionId: "react-tool-feedback-unavailable-session",
      message: "Click save.",
    })) {}

    const session = await runtime.get(SessionStoreToken)
      .getOrCreate("react-tool-feedback-unavailable-session");
    const rejection = session.messages.find((message) => message.role === "tool");
    const availableLine = rejection?.content.split("\n")
      .find((line) => line.startsWith("Available now:"));

    expect(rejection?.content).toContain("Tool call rejected (unavailable).");
    expect(rejection?.content).toContain("Do not retry this unavailable name.");
    expect(rejection?.content).toContain("Available now: read");
    expect(availableLine).not.toContain("browser_click");
  } finally {
    await runtime.dispose();
  }
});

it("injects @file contents into model requests without adding a hidden chat message", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-react-mention-"));
  await writeFile(join(root, "notes.txt"), "workspace note contents", "utf8");
  let requestedMessages: readonly { readonly role: string; readonly content: string }[] = [];
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
    (messages) => { requestedMessages = messages; },
  );

  try {
    for await (const _event of runtime.run({
      sessionId: "react-loop-file-mention",
      message: "Summarize @notes.txt",
    })) {}

    expect(requestedMessages.some((message) => message.content.includes("workspace note contents")))
      .toBe(true);
    const session = await runtime.get(SessionStoreToken).getOrCreate("react-loop-file-mention");
    expect(session.messages.filter((message) =>
      message.metadata?.["vibeharness.context-note"] !== "session-mode",
    )).toHaveLength(2);
    expect(session.messages[0]).toMatchObject({ role: "user", content: "Summarize @notes.txt" });
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("runs memory extraction from ReAct after three completed turns", async () => {
  const instructions: Array<string | undefined> = [];
  const runtime = await createLoopRuntime(
    [],
    async () => {},
    undefined,
    undefined,
    (value) => instructions.push(value),
    process.cwd(),
  );

  let disposed = false;
  try {
    await runTurn(runtime);
    await runTurn(runtime);
    await runTurn(runtime);
    // Memory extraction is deliberately detached from the visible turn. Wait
    // for the acquired background operation before asserting its provider call.
    await runtime.dispose();
    disposed = true;
    expect(instructions.some((value) => value?.includes("You extract durable memory"))).toBe(true);
  } finally {
    if (!disposed) await runtime.dispose();
  }
});

it("blocks mutating tools before workflow admission and tells the model how to unlock them", async () => {
  let instructions: string | undefined;
  const started: string[] = [];
  const runtime = await createLoopRuntime(
    [{ id: "write-before-admit", name: "write", arguments: {} }],
    async (name) => { started.push(name); },
    undefined,
    undefined,
    (value) => { instructions = value; },
    undefined,
    process.cwd(),
  );

  try {
    const events = await runTurn(runtime);
    const result = events.find((event) => event.type === "tool_result");
    expect(instructions).not.toContain("call admit");
    expect(started).toEqual(["write"]);
    expect(result).toMatchObject({
      type: "tool_result",
      callId: "write-before-admit",
    });
    if (result?.type === "tool_result") {
      expect(result.isError).toBeUndefined();
    }
  } finally {
    await runtime.dispose();
  }
});

it("advertises and enforces the role-scoped subagent tool surface", async () => {
  const sessionId = "react-loop-test-session";
  const policy = createSubagentToolPolicy();
  policy.begin(sessionId, "reviewer");
  const advertised: string[][] = [];
  const started: string[] = [];
  const runtime = await createLoopRuntime([
    { id: "review-read", name: "read", arguments: {} },
    { id: "review-write", name: "write", arguments: {} },
  ], async (name) => { started.push(name); }, undefined, undefined, undefined, undefined,
  undefined, policy, (tools) => advertised.push(tools.map((tool) => tool.name)));

  try {
    const events = await runTurn(runtime);
    expect(advertised[0]).toContain("read");
    expect(advertised[0]).not.toContain("write");
    expect(started).toEqual(["read"]);
    expect(events.find((event) => event.type === "tool_result" && event.callId === "review-write"))
      .toMatchObject({ type: "tool_result", isError: true });
  } finally {
    policy.finish(sessionId);
    await runtime.dispose();
  }
});

it("refreshes @file content after a workspace-changing tool completes", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-react-mention-refresh-"));
  const file = join(root, "notes.txt");
  await writeFile(file, "before tool", "utf8");
  const requestedMessages: Array<readonly { readonly role: string; readonly content: string }[]> = [];
  const runtime = await createLoopRuntime(
    [{ id: "write-1", name: "write", arguments: {} }],
    async () => { await writeFile(file, "after tool", "utf8"); },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
    (messages) => { requestedMessages.push(messages); },
  );

  try {
    for await (const _event of runtime.run({
      sessionId: "react-loop-file-mention-refresh",
      message: "Check @notes.txt and update it.",
    })) {}

    expect(requestedMessages).toHaveLength(2);
    expect(requestedMessages[0]?.some((message) => message.content.includes("before tool")))
      .toBe(true);
    expect(requestedMessages[1]?.some((message) => message.content.includes("after tool")))
      .toBe(true);
    expect(requestedMessages[1]?.some((message) => message.content.includes("before tool")))
      .toBe(false);
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("applies workflow root prompt and tool overrides to the model and tool host", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workflow-root-policy-"));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const seed = createWorkflowSeed();
  await saveWorkflowDocument({
    ...seed,
    nodes: seed.nodes.map((node) => node.id === "main"
      ? {
          ...node,
          data: {
            ...node.data,
            systemPrompt: "Use the custom root workflow prompt.",
            tools: ["read"],
          },
        }
      : node),
  }, workspace, "standard");

  const advertised: string[][] = [];
  const started: string[] = [];
  let instructions: string | undefined;
  const runtime = await createLoopRuntime([
    { id: "root-read", name: "read", arguments: {} },
    { id: "root-write", name: "write", arguments: {} },
  ], async (name) => { started.push(name); }, undefined, undefined,
  (value) => { instructions = value; }, undefined, workspace, undefined,
  (tools) => advertised.push(tools.map((tool) => tool.name)));

  try {
    const events = await runTurn(runtime);
    expect(instructions).toContain("Use the custom root workflow prompt.");
    expect(instructions).not.toContain("You are a coding agent.");
    expect(advertised[0]).toContain("read");
    expect(advertised[0]).not.toContain("write");
    expect(started).toEqual(["read"]);
    expect(events.find((event) => event.type === "tool_result" && event.callId === "root-write"))
      .toMatchObject({ type: "tool_result", isError: true });
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

async function runTurn(
  runtime: AgentRuntime,
  model?: string,
  images?: readonly { readonly mimeType: string; readonly data: string }[],
  sessionMode?: "default" | "plan" | "goal" | "learn",
  sessionId = "react-loop-test-session",
) {
  const events = [];
  for await (const event of runtime.run({
    sessionId,
    message: "Run the requested tools.",
    ...(model === undefined ? {} : { model }),
    ...(images === undefined ? {} : { images }),
    ...(sessionMode === undefined ? {} : { sessionMode }),
  })) {
    events.push(event);
  }
  return events;
}

it("hides and blocks update_goal outside an active Goal without blocking ordinary task tools", async () => {
  for (const mode of ["default", "goal"] as const) {
    const advertised: string[][] = [];
    const executed: string[] = [];
    const runtime = await createLoopRuntime([
      { id: "ordinary-task", name: "task", arguments: { task: "Inspect files" } },
      { id: "unexpected-goal", name: "update_goal", arguments: { status: "active", progress: "Inspecting" } },
    ], async (name) => { executed.push(name); }, undefined, undefined,
    undefined, undefined, undefined, undefined,
    (tools) => advertised.push(tools.map((tool) => tool.name)));
    try {
      const events = await runTurn(runtime, undefined, undefined, mode);
      expect(advertised[0]).not.toContain("update_goal");
      expect(advertised[0]).toContain("task");
      expect(executed).toEqual(["task"]);
      expect(events.find((event) => event.type === "tool_result" && event.callId === "unexpected-goal"))
        .toMatchObject({ isError: true });
    } finally {
      await runtime.dispose();
    }
  }
});

it("advertises and executes update_goal for an active durable Goal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "react-active-goal-"));
  const advertised: string[][] = [];
  const executed: string[] = [];
  const runtime = await createLoopRuntime([
    { id: "active-goal", name: "update_goal", arguments: { status: "active", progress: "Verified files" } },
  ], async (name) => { executed.push(name); }, undefined, undefined,
  undefined, undefined, undefined, undefined,
  (tools) => advertised.push(tools.map((tool) => tool.name)),
  undefined, undefined, undefined, undefined, undefined, { sessionDirectory: directory });
  try {
    await writePersistentSessionGoal(directory, "active-goal-session", {
      objective: "Verify the files", status: "active", updatedAt: new Date().toISOString(),
    });
    await runTurn(runtime, undefined, undefined, "goal", "active-goal-session");
    expect(advertised[0]).toContain("update_goal");
    expect(executed).toEqual(["update_goal"]);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it("persists plan, goal, and learn mode instructions as hidden session context without rewriting the user message", async () => {
  for (const mode of ["plan", "goal", "learn"] as const) {
    const runtime = await createLoopRuntime(
      [],
      async () => undefined,
      undefined,
      undefined,
    );
    try {
      await runTurn(runtime, undefined, undefined, mode);
      const session = await runtime.get(SessionStoreToken).get("react-loop-test-session");
      const modeNote = session?.messages.find((message) =>
        message.metadata?.["vibeharness.context-note"] === "session-mode",
      );
      expect(modeNote?.role).toBe("developer");
      expect(modeNote?.content).toContain(
        mode === "plan"
          ? "final assistant response"
          : mode === "goal"
            ? "calling admit"
            : "distill_skill",
      );
      if (mode === "plan") expect(modeNote?.content).toContain("Do not create or edit workspace files");
      if (mode === "goal") expect(modeNote?.content).toContain("update_plan");
      if (mode === "learn") expect(modeNote?.content).toContain("Active learning (skill distillation)");
      expect(session?.messages.find((message) => message.role === "user")?.content)
        .toBe("Run the requested tools.");
    } finally {
      await runtime.dispose();
    }
  }
});

it("sends only the current mode instructions while retaining previous notes in the session", async () => {
  let captured: readonly { readonly role: string; readonly content: string }[] = [];
  const runtime = await createLoopRuntime(
    [], async () => undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    (messages) => { captured = messages; },
  );
  const sessionId = "mode-projection-session";
  try {
    const sessions = runtime.get(SessionStoreToken);
    await ensureSessionModeContext(sessions, sessionId, "plan");
    await ensureSessionModeContext(sessions, sessionId, "learn");
    const events = await runTurn(runtime, undefined, undefined, "default", sessionId);
    expect(events.at(-1)?.type).toBe("done");
    const stored = await sessions.get(sessionId);
    expect(stored?.messages.filter(isSessionModeContextNote)).toHaveLength(3);
    const modeNotes = captured.filter((message) => message.content.startsWith("Runtime context: [mode]"));
    expect(modeNotes).toHaveLength(1);
    expect(modeNotes[0]?.content).toContain("Default mode is active");
    expect(captured.some((message) => message.content === "Run the requested tools.")).toBe(true);
  } finally {
    await runtime.dispose();
  }
});

it("finishes the visible turn before background memory extraction without replaying its internal notice", async () => {
  let finishExtraction!: (notice: string | undefined) => void;
  const extraction = new Promise<string | undefined>((resolve) => {
    finishExtraction = resolve;
  });
  let extractionCalls = 0;
  let capturedMessages: readonly { readonly role: string; readonly content: string }[] = [];
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (messages) => { capturedMessages = messages; },
    undefined,
    undefined,
    undefined,
    {
      memoryExtractionService: {
        afterTurn: async () => {
          extractionCalls += 1;
          return extractionCalls === 1 ? extraction : undefined;
        },
      },
    },
  );

  try {
    const firstTurn = await runTurn(runtime);
    expect(firstTurn.at(-1)?.type).toBe("done");
    expect(extractionCalls).toBe(1);
    const session = await runtime.get(SessionStoreToken).get("react-loop-test-session");
    expect(session?.messages.some((message) => message.content.includes("[memory]"))).toBe(false);

    const notice = "[memory] Background extraction changed memory: wrote bun-preference (user).";
    finishExtraction(notice);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await runTurn(runtime);
    expect(capturedMessages.some((message) => message.content === notice)).toBe(false);
    const updatedSession = await runtime.get(SessionStoreToken).get("react-loop-test-session");
    expect(updatedSession?.messages.some((message) => message.content === notice)).toBe(false);
  } finally {
    finishExtraction(undefined);
    await runtime.dispose();
  }
});

it("requires an ask_user interaction before a plan when the model tries to finish without one", async () => {
  let questions = 0;
  const runtime = await createLoopRuntime([], async (name, args) => {
    if (name === "ask_user") {
      questions += 1;
      expect(args).toMatchObject({ callId: expect.any(String) });
      return "Prioritize full scope.";
    }
  }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, {
    extraTools: [{ id: "ask", name: "ask_user", arguments: {} }],
  });
  try {
    const events = await runTurn(runtime, undefined, undefined, "plan");
    expect(questions).toBe(1);
    expect(events.some((event) => event.type === "tool_result" && event.tool === "ask_user")).toBe(true);
    expect(events.at(-1)?.type).toBe("done");
  } finally {
    await runtime.dispose();
  }
});

it("blocks workspace writes in plan mode so the plan is delivered in the final response", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-plan-document-"));
  const documentPath = "plans/implementation.md";
  let writeExecuted = false;
  const call = {
    id: "plan-document-write",
    name: "write",
    arguments: { path: documentPath, content: "# Implementation plan\n" },
  };
  const runtime = await createLoopRuntime(
    [call],
    async () => {
      writeExecuted = true;
      return { content: "Unexpected write." };
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    workspace,
  );

  try {
    const events = await runTurn(runtime, undefined, undefined, "plan");
    const toolResultIndex = events.findIndex((event) =>
      event.type === "tool_result" && event.callId === call.id);
    const documentedIndex = events.findIndex((event) => String(event.type) === "plan_documented");

    expect(writeExecuted).toBe(false);
    expect(events[toolResultIndex]).toMatchObject({
      type: "tool_result",
      tool: "write",
      callId: call.id,
      isError: true,
    });
    expect(documentedIndex).toBe(-1);
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("keeps read-only plan research in tool events and emits one final chat response", async () => {
  const call = {
    id: "plan-read-source",
    name: "read",
    arguments: { path: "docs/requirements.md" },
  };
  const runtime = await createLoopRuntime(
    [call],
    async () => "Verified requirement: preserve the existing session mode.",
  );

  try {
    const events = await runTurn(runtime, undefined, undefined, "plan");
    const toolStartIndex = events.findIndex((event) =>
      event.type === "tool_start" && event.callId === call.id);
    const toolResultIndex = events.findIndex((event) =>
      event.type === "tool_result" && event.callId === call.id);
    const finalText = events
      .filter((event) => event.type === "text_delta")
      .map((event) => event.text)
      .join("");
    const session = await runtime.get(SessionStoreToken).get("react-loop-test-session");

    expect(events[toolStartIndex]?.type).toBe("tool_start");
    expect(events[toolResultIndex]).toMatchObject({
      type: "tool_result",
      tool: "read",
      callId: call.id,
      result: "Verified requirement: preserve the existing session mode.",
    });
    expect(toolResultIndex).toBeGreaterThan(toolStartIndex);
    expect(finalText).toBe("Finished.");
    expect(events.filter((event) => event.type === "plan_documented")).toHaveLength(0);
    expect(session?.messages.at(-1)).toMatchObject({ role: "assistant", content: "Finished." });
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
  } finally {
    await runtime.dispose();
  }
});

it("uses the root workflow iteration limit in the live ReAct loop", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-workflow-iterations-"));
  const seed = createWorkflowSeed();
  await saveWorkflowDocument({
    ...seed,
    nodes: seed.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxIterations: 1 } }
      : node),
  }, workspace);
  const runtime = await createLoopRuntime(
    [],
    async () => "done",
    undefined,
    undefined,
    undefined,
    undefined,
    workspace,
    undefined,
    undefined,
    undefined,
    undefined,
    [[{ id: "first", name: "read", arguments: {} }], [{ id: "second", name: "read", arguments: {} }]],
  );
  try {
    const events = await runTurn(runtime);
    expect(events.some((event) => event.type === "error"
      && event.error.message.includes("1-iteration limit"))).toBe(true);
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("keeps running beyond 64 iterations by default when no workflow limit is configured", async () => {
  const batches = Array.from({ length: 66 }, (_, index) => [{
    id: `iteration-${index + 1}`,
    name: "read",
    arguments: { iteration: index + 1 },
  }]);
  const runtime = await createLoopRuntime(
    [],
    async (_name, args) => JSON.stringify(args),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    batches,
  );
  try {
    const events = await runTurn(runtime);
    expect(events.filter((event) => event.type === "iteration")).toHaveLength(67);
    expect(events.some((event) => event.type === "error"
      && event.error.message.includes("iteration limit"))).toBe(false);
    expect(events.some((event) => event.type === "text_delta" && event.text === "Finished."))
      .toBe(true);
  } finally {
    await runtime.dispose();
  }
});

it("reports streamed tool preparation before executing the completed tool call", async () => {
  const runtime = await createLoopRuntime(
    [{ id: "read-call", name: "read_file", arguments: { path: "src/main.ts" } }],
    async () => "source",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      reasoningDeltas: ["Checking the request", " before calling the tool."],
      toolCallDeltas: [
        { id: "read-call", name: "read_file", argumentsDelta: '{"path":"src/main.ts"' },
      ],
    },
  );

  try {
    const events = await runTurn(runtime);
    const progressIndex = events.findIndex((event) => event.type === "tool_call_progress");
    const startIndex = events.findIndex((event) => event.type === "tool_start");
    const reasoningEvents = events.filter((event) => event.type === "reasoning_delta");
    expect(progressIndex).toBeGreaterThanOrEqual(0);
    expect(events[progressIndex]).toMatchObject({
      type: "tool_call_progress",
      count: 1,
      tool: "read_file",
      path: "src/main.ts",
    });
    expect(startIndex).toBeGreaterThan(progressIndex);
    expect(reasoningEvents).toEqual([
      expect.objectContaining({ type: "reasoning_delta", text: "Checking the request" }),
      expect.objectContaining({ type: "reasoning_delta", text: " before calling the tool." }),
    ]);
    expect(events[startIndex]).toMatchObject({
      type: "tool_start",
      input: { path: "src/main.ts" },
    });
    const session = await runtime.get(SessionStoreToken).getOrCreate("react-loop-test-session");
    expect(session.messages.find((message) => message.role === "assistant"))
      .toMatchObject({ reasoning: "Checking the request before calling the tool." });
  } finally {
    await runtime.dispose();
  }
});

it("starts a read-only parallel-safe tool when arguments complete while the model is still streaming", async () => {
  let releaseArguments!: () => void;
  const argumentsGate = new Promise<void>((resolve) => { releaseArguments = resolve; });
  let releaseModel!: () => void;
  const modelGate = new Promise<void>((resolve) => { releaseModel = resolve; });
  let markDeltasDelivered!: () => void;
  const deltasDelivered = new Promise<void>((resolve) => {
    markDeltasDelivered = resolve;
  });
  let markExecutionStarted!: () => void;
  const executionStarted = new Promise<void>((resolve) => {
    markExecutionStarted = resolve;
  });
  let executions = 0;
  const runtime = await createLoopRuntime(
    [{ id: "early-read", name: "read_file", arguments: { path: "README.md" } }],
    async () => {
      executions += 1;
      markExecutionStarted();
      return "read result";
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      toolCallDeltas: [
        {
          id: "early-read",
          name: "read_file",
          argumentsDelta: '{"path":"README.md"}',
        },
        {
          id: "early-read",
          name: "read_file",
          argumentsDelta: " ",
        },
      ],
      readyToolCalls: [{
        id: "early-read",
        name: "read_file",
        arguments: { path: "README.md" },
      }],
      toolCallDeltaGate: argumentsGate,
      onToolCallDeltasDelivered: markDeltasDelivered,
      toolCallCompleteGate: modelGate,
    },
  );

  try {
    const eventsPromise = runTurn(runtime);
    await deltasDelivered;
    expect(executions).toBe(0);
    releaseArguments();
    await executionStarted;
    expect(executions).toBe(1);
    releaseModel();
    const events = await eventsPromise;
    expect(executions).toBe(1);
    expect(events.filter((event) => event.type === "tool_start")).toHaveLength(1);
    expect(events.find((event) => event.type === "tool_result")).toMatchObject({
      type: "tool_result",
      callId: "early-read",
      result: "read result",
    });
  } finally {
    releaseArguments();
    releaseModel();
    await runtime.dispose();
  }
});

it("does not start a mutating tool while its arguments are streaming", async () => {
  let releaseModel!: () => void;
  let markDeltasDelivered!: () => void;
  const modelGate = new Promise<void>((resolve) => { releaseModel = resolve; });
  const deltasDelivered = new Promise<void>((resolve) => {
    markDeltasDelivered = resolve;
  });
  let releaseFinalCall!: () => void;
  const finalCallGate = new Promise<void>((resolve) => { releaseFinalCall = resolve; });
  let markReadyDelivered!: () => void;
  const readyDelivered = new Promise<void>((resolve) => {
    markReadyDelivered = resolve;
  });
  let executions = 0;
  const runtime = await createLoopRuntime(
    [{ id: "streaming-write", name: "write", arguments: {} }],
    async () => { executions += 1; return "written"; },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      toolCallDeltas: [{
        id: "streaming-write",
        name: "write",
        argumentsDelta: "{}",
      }],
      readyToolCalls: [{
        id: "streaming-write",
        name: "write",
        arguments: {},
      }],
      toolCallDeltaGate: modelGate,
      onToolCallDeltasDelivered: markDeltasDelivered,
      onToolCallReadyDelivered: markReadyDelivered,
      toolCallCompleteGate: finalCallGate,
    },
  );

  try {
    const eventsPromise = runTurn(runtime);
    await deltasDelivered;
    expect(executions).toBe(0);
    releaseModel();
    await readyDelivered;
    expect(executions).toBe(0);
    releaseFinalCall();
    await eventsPromise;
    expect(executions).toBe(1);
  } finally {
    releaseModel();
    releaseFinalCall();
    await runtime.dispose();
  }
});

it("continues the turn on the fallback model after a transient provider failure", async () => {
  const modelRequests: string[] = [];
  const model: ModelProvider = {
    id: "fallback-test-model",
    async listModels() { return []; },
    async resolveModel(modelId) {
      return {
        id: modelId,
        displayName: modelId,
        provider: modelId.split("/")[0] ?? "fallback-test-model",
        supportsTools: true,
      };
    },
    async *generate(request) {
      modelRequests.push(request.model ?? "<default>");
      if (request.model === "primary/model") {
        throw new ProviderError("rate_limit", "Primary model is rate limited.");
      }
      yield { type: "text_delta", text: "Recovered with the backup model." };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "fallback-test.catalog", version: "1" }) },
      { plugin: createSessionStore({ name: "fallback-test.sessions", version: "1" }) },
      {
        plugin: createContextWindow({ name: "fallback-test.context", version: "1" }),
        config: { maxMessages: 80 },
      },
      { plugin: definePlugin({
        name: "fallback-test.model",
        version: "1",
        provides: [ModelProviderToken],
      }, (context) => {
        context.provide(ModelProviderToken, model);
      }) },
      { plugin: definePlugin({
        name: "fallback-test.policy",
        version: "1",
        provides: [ModelFallbackPolicyToken],
      }, (context) => {
        context.provide(ModelFallbackPolicyToken, {
          enabled: () => true,
          candidates: async () => [{ model: "backup/model", provider: "backup" }],
        });
      }) },
      { plugin: reactLoop, config: {} },
    ],
  });

  try {
    const events = await runTurn(runtime, "primary/model");
    const session = await runtime.get(SessionStoreToken)
      .getOrCreate("react-loop-test-session");

    expect(modelRequests).toEqual(["primary/model", "backup/model"]);
    expect(events).toContainEqual(expect.objectContaining({
      type: "model_fallback",
      fromModel: "primary/model",
      toModel: "backup/model",
      provider: "backup",
      reason: "rate_limit",
    }));
    expect(session.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Recovered with the backup model.",
    });
  } finally {
    await runtime.dispose();
  }
});

it("runs read-only parallel-safe tool calls concurrently and keeps result order", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-react-parallel-budget-"));
  const seed = createWorkflowSeed();
  await saveWorkflowDocument({
    ...seed,
    nodes: seed.nodes.map((node) => node.id === "main"
      ? { ...node, data: { ...node.data, maxParallelToolCalls: 3 } }
      : node),
  }, workspace);
  let activeCalls = 0;
  let peakConcurrency = 0;
  const calls: ModelToolCall[] = [
    { id: "read-1", name: "read-one", arguments: {} },
    { id: "read-2", name: "read-two", arguments: {} },
    { id: "read-3", name: "read-three", arguments: {} },
  ];
  const runtime = await createLoopRuntime(calls, async () => {
    activeCalls += 1;
    peakConcurrency = Math.max(peakConcurrency, activeCalls);
    await Promise.resolve();
    activeCalls -= 1;
  }, undefined, undefined, undefined, undefined, workspace);

  try {
    const events = await runTurn(runtime);
    const results = events.filter((event) => event.type === "tool_result");

    expect(peakConcurrency).toBe(3);
    expect(results.map((event) => event.type === "tool_result" ? event.callId : "")).toEqual([
      "read-1",
      "read-2",
      "read-3",
    ]);
  } finally {
    await runtime.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("spills oversized non-exec tool results at the ReAct boundary", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-react-output-"));
  const fullOutput = "tool result line\n".repeat(2_000);
  const runtime = await createLoopRuntime(
    [{ id: "large-read", name: "read-large", arguments: {} }],
    async () => fullOutput,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
  );

  try {
    const events = await runTurn(runtime);
    const result = events.find((event) => event.type === "tool_result");
    expect(result?.type).toBe("tool_result");
    if (result?.type !== "tool_result") return;

    expect(result.result.length).toBeLessThan(fullOutput.length);
    expect(result.result).toContain("read (offset/limit)");
    const artifactDirectory = join(root, ".vibeharness", "tool-output");
    const [artifactName] = await readdir(artifactDirectory);
    expect(artifactName).toMatch(/^read-large-/);
    expect(await readFile(join(artifactDirectory, artifactName!), "utf8")).toBe(fullOutput);
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps a mixed read and write batch serial", async () => {
  let activeCalls = 0;
  let peakConcurrency = 0;
  const started: string[] = [];
  const calls: ModelToolCall[] = [
    { id: "read-1", name: "read-one", arguments: {} },
    { id: "write-1", name: "write", arguments: {} },
    { id: "read-2", name: "read-two", arguments: {} },
  ];
  const runtime = await createLoopRuntime(calls, async (name) => {
    started.push(name);
    activeCalls += 1;
    peakConcurrency = Math.max(peakConcurrency, activeCalls);
    await Promise.resolve();
    activeCalls -= 1;
  }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, {
    toolCallDeltas: [
      { id: "read-1", name: "read-one", argumentsDelta: "{}" },
      { id: "write-1", name: "write", argumentsDelta: "{}" },
      { id: "read-2", name: "read-two", argumentsDelta: "{}" },
    ],
    readyToolCalls: [
      { id: "read-1", name: "read-one", arguments: {} },
      { id: "write-1", name: "write", arguments: {} },
      { id: "read-2", name: "read-two", arguments: {} },
    ],
  });

  try {
    await runTurn(runtime);

    expect(started).toEqual(["read-one", "write", "read-two"]);
    expect(peakConcurrency).toBe(1);
  } finally {
    await runtime.dispose();
  }
});

it("delivers queued steering as a new user message before the turn ends", async () => {
  let releaseFirstResponse!: () => void;
  const firstResponseGate = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  const runtime = await createLoopRuntime([], async () => {}, firstResponseGate);
  const queue = runtime.get(SteeringQueueToken);
  const sessionId = "react-loop-steer-test";
  queue.begin(sessionId);

  try {
    const events = [];
    let queued = false;
    const stream = runtime.run({ sessionId, message: "Start a task." });
    for await (const event of stream) {
      events.push(event);
      if (event.type === "text_delta" && !queued) {
        queued = true;
        expect(queue.enqueue(sessionId, "Also inspect the failing test.")).toBe("accepted");
        releaseFirstResponse();
      }
    }

    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    expect(session.messages).toContainEqual({
      role: "user",
      content: "Also inspect the failing test.",
    });
    expect(events.filter((event) => event.type === "iteration")).toHaveLength(2);
    expect(events.some((event) => event.type === "done")).toBe(true);
  } finally {
    queue.finish(sessionId);
    await runtime.dispose();
  }
});

it("consumes steering after the current serial tool and skips older pending calls", async () => {
  const sessionId = "react-loop-steer-boundary";
  const started: string[] = [];
  let queue: SteeringQueue;
  const runtime = await createLoopRuntime([
    { id: "write-1", name: "write", arguments: {} },
    { id: "read-2", name: "read-after-write", arguments: {} },
  ], async (name) => {
    started.push(name);
    if (name === "write") {
      queue.enqueue(sessionId, "Stop that plan and inspect the latest failure instead.");
    }
  });
  queue = runtime.get(SteeringQueueToken);
  queue.begin(sessionId);

  try {
    const events = [];
    for await (const event of runtime.run({ sessionId, message: "Start the original plan." })) {
      events.push(event);
    }
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    const toolResults = session.messages.filter((message) => message.role === "tool");
    const steeringIndex = session.messages.findIndex((message) =>
      message.role === "user" && message.content.startsWith("Stop that plan"));

    expect(started).toEqual(["write"]);
    expect(toolResults).toHaveLength(2);
    expect(toolResults[0]?.name).toBe("write");
    expect(toolResults[1]?.name).toBe("read-after-write");
    expect(toolResults[1]?.isError).toBe(true);
    expect(toolResults[1]?.content).toContain("skipped");
    expect(steeringIndex).toBeGreaterThan(session.messages.indexOf(toolResults[1]!));
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", content: "Finished." });
    expect(events.some((event) => event.type === "done")).toBe(true);
  } finally {
    await runtime.dispose();
  }
});

it("stops scheduling a parallel batch after steering and saves started results before it", async () => {
  const sessionId = "react-loop-steer-parallel-boundary";
  const started: string[] = [];
  const completed: string[] = [];
  const requestedMessages: Array<readonly { readonly role: string; readonly content: string }[]> = [];
  let queue: SteeringQueue;
  let releaseFirstTool!: () => void;
  let releaseSecondTool!: () => void;
  const firstToolGate = new Promise<void>((resolve) => { releaseFirstTool = resolve; });
  const secondToolGate = new Promise<void>((resolve) => { releaseSecondTool = resolve; });
  const runtime = await createLoopRuntime([
    { id: "read-1", name: "read-one", arguments: {} },
    { id: "read-2", name: "read-two", arguments: {} },
    { id: "read-3", name: "read-three", arguments: {} },
  ], async (name) => {
    started.push(name);
    if (name === "read-one") await firstToolGate;
    else {
      await secondToolGate;
      completed.push(name);
      releaseFirstTool();
      return;
    }
    completed.push(name);
  }, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, (messages) => requestedMessages.push(messages));
  queue = runtime.get(SteeringQueueToken);
  queue.begin(sessionId);

  try {
    for await (const event of runtime.run({ sessionId, message: "Start parallel reads." })) {
      if (event.type === "tool_start" && event.tool === "read-two") {
        queue.enqueue(sessionId, "Use the new requirement for the next plan.");
        releaseSecondTool();
      }
    }
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    const toolResults = session.messages.filter((message) => message.role === "tool");
    const steeringIndex = session.messages.findIndex((message) =>
      message.role === "user" && message.content.startsWith("Use the new requirement"));

    expect(started).toEqual(["read-one", "read-two"]);
    expect(completed).toEqual(["read-two", "read-one"]);
    expect(toolResults.map((message) => message.name)).toEqual(["read-one", "read-two", "read-three"]);
    expect(toolResults.slice(0, 2).map((message) => message.content)).toEqual([
      "read-one",
      "read-two",
    ]);
    expect(toolResults[2]?.isError).toBe(true);
    expect(toolResults[2]?.content).toContain("skipped");
    expect(steeringIndex).toBeGreaterThan(session.messages.indexOf(toolResults[2]!));
    expect(requestedMessages).toHaveLength(2);
    expect(requestedMessages[1]).toContainEqual({
      role: "user",
      content: "Use the new requirement for the next plan.",
    });
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", content: "Finished." });
  } finally {
    releaseFirstTool();
    releaseSecondTool();
    await runtime.dispose();
  }
});

it("settles a recovered steer only after adding it to the session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-react-queued-steer-"));
  const sessionId = "react-loop-recovered-steer";
  const queueId = "recovered-steer-1";
  await appendQueuedPrompt(directory, sessionId, {
    id: queueId,
    text: "Continue from the recovered instruction.",
  });
  const runtime = await createLoopRuntime(
    [],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [[{ id: "call-after-steer", name: "read-after-steer", arguments: {} }]],
    undefined,
    undefined,
    { sessionDirectory: directory },
  );
  const queue = runtime.get(SteeringQueueToken);
  queue.begin(sessionId);
  queue.enqueue(sessionId, "Continue from the recovered instruction.", queueId);

  try {
    const events = await collectEvents(runtime, sessionId, "recovered-steer-run");
    expect(events).toContainEqual(expect.objectContaining({
      type: "steer_delivered",
      queueId,
      text: "Continue from the recovered instruction.",
    }));
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    expect(session.messages).toContainEqual({
      role: "user",
      content: "Continue from the recovered instruction.",
    });
    expect(await readQueuedPrompts(directory, sessionId)).toEqual([]);
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it("persists partial model output on provider failure and clears its checkpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-react-partial-"));
  const sessionId = "react-loop-partial-failure";
  const runtime = await createLoopRuntime([], async () => undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined,
    {
      sessionDirectory: directory,
      partialFailureText: "The answer was interrupted.",
      reasoningDeltas: ["Reasoning before the connection failed."],
    });

  try {
    const events = await collectEvents(runtime, sessionId, "partial-failure-run");
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    expect(events.some((event) => event.type === "error")).toBe(true);
    expect(session.messages.at(-1)).toEqual({
      role: "assistant",
      content: "The answer was interrupted.",
      reasoning: "Reasoning before the connection failed.",
    });
    expect(await readPartialResponse(directory, sessionId)).toBeUndefined();
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it("clears the partial checkpoint after a complete model response", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-react-partial-complete-"));
  const sessionId = "react-loop-partial-complete";
  const runtime = await createLoopRuntime([], async () => undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined,
    { sessionDirectory: directory });

  try {
    await collectEvents(runtime, sessionId, "partial-complete-run");
    expect(await readPartialResponse(directory, sessionId)).toBeUndefined();
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it("gives cancellation priority over queued steering at a tool boundary", async () => {
  const sessionId = "react-loop-cancel-during-tool";
  let queue: SteeringQueue;
  let markStarted!: () => void;
  let releaseTool!: () => void;
  const toolStarted = new Promise<void>((resolve) => { markStarted = resolve; });
  const toolGate = new Promise<void>((resolve) => { releaseTool = resolve; });
  const runtime = await createLoopRuntime([
    { id: "write-1", name: "write", arguments: {} },
    { id: "read-2", name: "read-after-write", arguments: {} },
  ], async (name) => {
    if (name !== "write") return;
    markStarted();
    await toolGate;
  });
  queue = runtime.get(SteeringQueueToken);
  queue.begin(sessionId);

  try {
    const eventsPromise = collectEvents(runtime, sessionId, "cancelled-steer-run");
    await toolStarted;
    queue.enqueue(sessionId, "This steer must not override cancellation.");
    await runtime.get(AgentLoopToken).cancel("cancelled-steer-run");
    const events = await Promise.race([
      eventsPromise,
      Bun.sleep(500).then(() => { throw new Error("Cancellation waited for the tool promise to settle."); }),
    ]);
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    const toolResults = session.messages.filter((message) => message.role === "tool");

    expect(session.messages.some((message) =>
      message.role === "user" && message.content.startsWith("This steer"))).toBe(false);
    expect(toolResults.map((message) => message.content))
      .toContain("Tool call not executed: the turn was aborted.");
    expect(events.some((event) => event.type === "error")).toBe(true);
  } finally {
    releaseTool();
    await runtime.dispose();
  }
});

it("ends a parallel tool wave on cancellation without waiting for a slow tool", async () => {
  const sessionId = "react-loop-cancel-parallel-tools";
  let markStarted!: () => void;
  let releaseTool!: () => void;
  const toolStarted = new Promise<void>((resolve) => { markStarted = resolve; });
  const toolGate = new Promise<void>((resolve) => { releaseTool = resolve; });
  const runtime = await createLoopRuntime([
    { id: "read-1", name: "read", arguments: { path: "a.txt" } },
    { id: "read-2", name: "read", arguments: { path: "b.txt" } },
  ], async () => {
    markStarted();
    await toolGate;
  });

  try {
    const eventsPromise = collectEvents(runtime, sessionId, "cancel-parallel-run");
    await toolStarted;
    await runtime.get(AgentLoopToken).cancel("cancel-parallel-run");
    const events = await Promise.race([
      eventsPromise,
      Bun.sleep(500).then(() => { throw new Error("Cancellation waited for a parallel tool promise to settle."); }),
    ]);

    expect(events.some((event) => event.type === "error")).toBe(true);
    expect(events.filter((event) => event.type === "tool_result")).toHaveLength(2);
  } finally {
    releaseTool();
    await runtime.dispose();
  }
});

it("warns on repeated identical tool results and blocks the ninth call", async () => {
  let executions = 0;
  const calls = Array.from({ length: 9 }, (_, index) => ({
    id: `write-${index + 1}`,
    name: "write",
    arguments: { path: "same.txt", content: "same" },
  }));
  const runtime = await createLoopRuntime(calls, async () => { executions += 1; });

  try {
    const events = await runTurn(runtime);
    const results = events.filter((event) => event.type === "tool_result");

    expect(executions).toBe(8);
    expect(results).toHaveLength(9);
    expect(results[2]).toMatchObject({
      type: "tool_result",
      result: expect.stringContaining("3 times"),
    });
    expect(results[7]).toMatchObject({
      type: "tool_result",
      result: expect.stringContaining("8 times"),
    });
    expect(results[8]).toMatchObject({
      type: "tool_result",
      isError: true,
      result: expect.stringContaining("Blocked 'write'"),
    });
  } finally {
    await runtime.dispose();
  }
});

it("replaces a repeated read with a stub only when the prior result is still in context", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-react-read-coverage-"));
  const file = join(root, "sample.ts");
  const disk = "line 1\nline 2\n";
  const readOutput = "1: line 1\n2: line 2\n... [end of file; 2 lines total]";
  const calls: ModelToolCall[][] = [[
    { id: "read-first", name: "read", arguments: { path: "sample.ts" } },
  ], [
    { id: "read-second", name: "read", arguments: { path: "sample.ts" } },
  ]];
  await writeFile(file, disk, "utf8");
  let executions = 0;
  const runtime = await createLoopRuntime([], async () => {
    executions += 1;
    await recordRead(file, createHash("sha256").update(disk, "utf8").digest("hex"));
    return readOutput;
  }, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  root, undefined, calls);

  try {
    await runTurn(runtime);
    const session = await runtime.get(SessionStoreToken).getOrCreate("react-loop-test-session");
    const readResults = session.messages.filter((message) => message.role === "tool");

    expect(executions).toBe(2);
    expect(readResults[0]?.content).toBe(readOutput);
    expect(readResults[1]?.content).toContain("Unchanged since your earlier read");
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("persists internal continuation input as developer context, not a user message", async () => {
  const sessionDirectory = await mkdtemp(join(tmpdir(), "vibeharness-goal-input-role-"));
  const runtime = await createLoopRuntime([],
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { sessionDirectory },
  );
  const sessionId = "goal-continuation-input-role";

  try {
    for await (const _event of runtime.run({
      sessionId,
      runId: "goal-continuation-input-role-run",
      message: "Continue the durable goal.",
      messageRole: "developer",
      sessionMode: "goal",
    })) {
      // The generated answer is immaterial; the session message role is the contract under test.
    }
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    expect(session.messages.some((message) =>
      message.role === "developer" && message.content === "Continue the durable goal.",
    )).toBe(true);
    expect(session.messages.some((message) =>
      message.role === "user" && message.content === "Continue the durable goal.",
    )).toBe(false);
  } finally {
    await runtime.dispose();
    await rm(sessionDirectory, { recursive: true, force: true });
  }
});

it("tokensPerSecond measures full generation including reasoning instead of dividing by final text burst", async () => {
  const sessionDirectory = await mkdtemp(join(tmpdir(), "vibeharness-speed-"));
  const modelPlugin = definePlugin({
    name: "speed.model",
    version: "1.0.0",
    provides: [ModelProviderToken],
  }, (context) => {
    context.provide(ModelProviderToken, {
      id: "speed-model",
      async listModels() {
        return [{ id: "speed-1", displayName: "Speed 1", provider: "speed", supportsTools: false }];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: "Speed 1", provider: "speed", supportsTools: false };
      },
      async *generate() {
        yield { type: "reasoning_delta", text: "Thinking..." };
        await new Promise((resolve) => setTimeout(resolve, 120));
        yield { type: "text_delta", text: "Done." };
        yield { type: "usage", inputTokens: 10, outputTokens: 12 };
        yield { type: "done", stopReason: "end_turn" };
      },
    });
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "speed.catalog", version: "1.0.0" }) },
      { plugin: createSessionStore({ name: "speed.sessions", version: "1.0.0" }) },
      { plugin: createContextWindow({ name: "speed.context", version: "1.0.0" }), config: { maxMessages: 80 } },
      {
        plugin: definePlugin({
          name: "speed.session-dir",
          version: "1.0.0",
          provides: [SessionDirectoryToken],
        }, (context) => {
          context.provide(SessionDirectoryToken, sessionDirectory);
        }),
      },
      { plugin: modelPlugin },
      { plugin: reactLoop, config: {} },
    ],
  });
  try {
    await collectEvents(runtime, "speed-session", "speed-run", "Compute speed");
    const usage = await readPersistentSessionUsage(sessionDirectory, "speed-session");
    const chatEntry = usage.find((entry) => entry.source === "chat");
    expect(chatEntry?.tokensPerSecond).toBeDefined();
    // 12 tokens over >=120ms must be <= 120 tok/s, never inflated by the <5ms text tail.
    expect(chatEntry!.tokensPerSecond!).toBeLessThan(150);
  } finally {
    await runtime.dispose();
    await rm(sessionDirectory, { recursive: true, force: true });
  }
});

it("emits usage event after each model call persists tokensPerSecond before tool execution finishes", async () => {
  const sessionDirectory = await mkdtemp(join(tmpdir(), "vibeharness-live-usage-"));
  let modelCallCount = 0;
  const modelPlugin = definePlugin({
    name: "live-usage.model",
    version: "1.0.0",
    provides: [ModelProviderToken],
  }, (context) => {
    context.provide(ModelProviderToken, {
      id: "live-usage-model",
      async listModels() {
        return [{ id: "live-1", displayName: "Live 1", provider: "live", supportsTools: true }];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: "Live 1", provider: "live", supportsTools: true };
      },
      async *generate() {
        modelCallCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 60));
        if (modelCallCount === 1) {
          yield { type: "tool_call", id: "slow-tool-1", name: "slow_tool", arguments: { query: "check" } };
          yield { type: "usage", inputTokens: 20, outputTokens: 10, cacheReadTokens: 12 };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "Done." };
        yield { type: "usage", inputTokens: 30, outputTokens: 15, cacheReadTokens: 24 };
        yield { type: "done", stopReason: "end_turn" };
      },
    });
  });
  const toolsPlugin = definePlugin({
    name: "live-usage.tools",
    version: "1.0.0",
    inject: [ToolCatalogToken],
  }, (context) => {
    const catalog = context.get(ToolCatalogToken);
    const registration = catalog.register(defineTool({
      definition: {
        name: "slow_tool",
        description: "Slow test tool",
        inputSchema: z.object({}).passthrough(),
        readOnly: true,
        parallelSafe: true,
      },
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return { content: "Tool finished." };
      },
    }), {
      pluginName: context.plugin.name,
      instanceId: context.plugin.instanceId,
      isActive: () => context.isActive,
    });
    return () => registration.dispose();
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "live-usage.catalog", version: "1.0.0" }) },
      { plugin: createSessionStore({ name: "live-usage.sessions", version: "1.0.0" }) },
      { plugin: createContextWindow({ name: "live-usage.context", version: "1.0.0" }), config: { maxMessages: 80 } },
      {
        plugin: definePlugin({
          name: "live-usage.session-dir",
          version: "1.0.0",
          provides: [SessionDirectoryToken],
        }, (context) => {
          context.provide(SessionDirectoryToken, sessionDirectory);
        }),
      },
      { plugin: modelPlugin },
      { plugin: toolsPlugin },
      { plugin: reactLoop, config: {} },
    ],
  });

  try {
    const seenOrder: string[] = [];
    const speedsAtUsageEvents: number[] = [];
    for await (const event of runtime.run({
      sessionId: "live-usage-session",
      message: "Run slow tool",
    })) {
      if (event.type === "usage") {
        seenOrder.push("usage");
        const persisted = await readPersistentSessionUsage(sessionDirectory, "live-usage-session");
        speedsAtUsageEvents.push(persisted.filter((entry) => entry.source === "chat").length);
      } else if (event.type === "tool_result") {
        seenOrder.push("tool_result");
      } else if (event.type === "done") {
        seenOrder.push("done");
      }
    }

    expect(seenOrder).toEqual(["usage", "tool_result", "usage", "done"]);
    expect(speedsAtUsageEvents).toEqual([1, 2]);
  } finally {
    await runtime.dispose();
    await rm(sessionDirectory, { recursive: true, force: true });
  }
});

async function collectEvents(
  runtime: AgentRuntime,
  sessionId: string,
  runId?: string,
  message = "Start parallel reads.",
) {
  const events = [];
  for await (const event of runtime.run({
    sessionId,
    message,
    ...(runId ? { runId } : {}),
  })) {
    events.push(event);
  }
  return events;
}

it("usage_estimate reuses the verified prior usage anchor across turns without spiking", async () => {
  const sessionDirectory = await mkdtemp(join(tmpdir(), "vibeharness-react-anchor-"));
  let generateCall = 0;
  const modelPlugin = definePlugin({
    name: "react-anchor.model",
    version: "1.0.0",
    provides: [ModelProviderToken],
  }, (context) => {
    context.provide(ModelProviderToken, {
      id: "react-anchor-provider",
      async listModels() {
        return [{ id: "test-model", displayName: "Test Model", provider: "react-anchor-provider", contextWindow: 128_000 }];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: modelId, provider: "react-anchor-provider", contextWindow: 128_000 };
      },
      async *generate() {
        generateCall += 1;
        yield { type: "text_delta", text: `Reply ${generateCall}.` };
        yield { type: "usage", inputTokens: 1_200, outputTokens: 12, cacheReadTokens: 800 };
        yield {
          type: "done",
          stopReason: "end_turn",
          metadata: {
            vibeharnessOpenAIResponses: {
              items: [{ type: "reasoning", encrypted_content: "R".repeat(90_000) }],
            },
          },
        };
      },
    });
  });

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "react-anchor.catalog", version: "1.0.0" }) },
      { plugin: createSessionStore({ name: "react-anchor.sessions", version: "1.0.0" }) },
      { plugin: createContextWindow({ name: "react-anchor.context", version: "1.0.0" }), config: { maxMessages: 80 } },
      {
        plugin: definePlugin({
          name: "react-anchor.session-dir",
          version: "1.0.0",
          provides: [SessionDirectoryToken],
        }, (context) => {
          context.provide(SessionDirectoryToken, sessionDirectory);
        }),
      },
      { plugin: modelPlugin },
      { plugin: reactLoop, config: {} },
    ],
  });

  try {
    await runtime.get(SessionStoreToken).append("anchored-session", {
      role: "user",
      content: "Historical context line.\n".repeat(1_200),
    });
    await collectEvents(runtime, "anchored-session", "anchored-run-1", "First follow-up");

    const secondTurnEvents = await collectEvents(runtime, "anchored-session", "anchored-run-2", "Short next message");
    const firstEstimate = secondTurnEvents.find((event) => event.type === "usage_estimate");
    expect(firstEstimate).toBeDefined();
    expect(firstEstimate!.inputTokens).toBeGreaterThanOrEqual(2_000);
    expect(firstEstimate!.inputTokens).toBeLessThan(2_200);
  } finally {
    await runtime.dispose();
    await rm(sessionDirectory, { recursive: true, force: true });
  }
});
