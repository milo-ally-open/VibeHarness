import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ModelProviderToken,
  SessionStoreToken,
  SubagentRunnerToken,
  createContextWindow,
  createRuntime,
  createSessionStore,
  createToolCatalog,
  definePlugin,
  type ModelProvider,
  type AgentRuntime,
} from "@vibeharness/sdk";
import { reactLoop } from "../../loop/module.js";
import {
  subagentRunnerPlugin,
  type SubagentProgressEvent,
} from "./runner.js";
import { taskTool } from "../../tools/module.js";
import {
  createWorkflowSeed,
  saveAgentArchitecture,
  saveWorkflowDocument,
} from "../../architecture/module.js";
import { workflowSessions } from "../../architecture/Workflow/workflowSessions.js";
import { SubagentToolPolicyToken } from "./toolPolicy.js";
import {
  SessionDirectoryToken,
  readPersistentSessionTraceId,
} from "../../context/Sessions/sessions.js";
import { readChildContext } from "../Contexts/childContextStore.js";

describe("subagent delegation", () => {
  it("does not impose token, tool-call, or time budgets on default child roles", async () => {
    const previousWorkspace = process.env.VIBEHARNESS_WORKSPACE_ROOT;
    const workspace = await mkdtemp(join(tmpdir(), "vibeharness-unlimited-child-"));
    process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
    let childBudget: Record<string, number | null> | undefined;
    let childInstructions = "";
    const fakeRuntime = {
      run(input: { readonly budget?: Record<string, number | null>; readonly instructions?: string }) {
        childBudget = input.budget;
        childInstructions = input.instructions ?? "";
        return (async function* () {
          yield { type: "text_delta", text: "done" };
        })();
      },
      usage() {
        return { inputTokens: 0, outputTokens: 0 };
      },
    } as unknown as AgentRuntime;
    const runtime = await createRuntime({
      plugins: [{ plugin: subagentRunnerPlugin(fakeRuntime) }],
    });
    try {
      await runtime.get(SubagentRunnerToken).run({
        parentRunId: "unlimited-parent",
        sessionId: "unlimited-session",
        task: "Do the assigned work.",
        depth: 0,
      });
      expect(childBudget).toBeUndefined();
      expect(childInstructions).toContain("Do not impose token, tool-call, or elapsed-time budgets");
    } finally {
      await runtime.dispose();
      if (previousWorkspace === undefined) delete process.env.VIBEHARNESS_WORKSPACE_ROOT;
      else process.env.VIBEHARNESS_WORKSPACE_ROOT = previousWorkspace;
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("allows the host to stop one child without cancelling its parent run", async () => {
    let runtime: AgentRuntime;
    let childController: AbortController | undefined;
    const parentController = new AbortController();
    const progress: SubagentProgressEvent[] = [];
    const fakeRuntime = {
      run(input: { readonly signal?: AbortSignal }) {
        return (async function* () {
          await new Promise<void>((resolve) => {
            if (input.signal?.aborted) {
              resolve();
              return;
            }
            input.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          throw input.signal?.reason ?? new DOMException("Stopped", "AbortError");
        })();
      },
      usage() {
        return { inputTokens: 3, outputTokens: 2 };
      },
    } as unknown as AgentRuntime;

    runtime = await createRuntime({
      plugins: [{
        plugin: subagentRunnerPlugin(fakeRuntime, {
          linkSession: (_childSessionId, _parentSessionId, controller) => {
            childController = controller;
            return () => undefined;
          },
          onProgress: (event) => progress.push(event),
        }),
      }],
    });

    try {
      const pending = runtime.get(SubagentRunnerToken).run({
        parentRunId: "parent-run",
        sessionId: "parent-session",
        task: "long child task",
        depth: 0,
      }, { signal: parentController.signal });
      const deadline = Date.now() + 2_000;
      while (!childController && Date.now() < deadline) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 1));
      }
      expect(childController).toBeDefined();
      childController?.abort(new DOMException("Stopped from the host.", "AbortError"));

      const result = await pending as Awaited<typeof pending> & {
        readonly status?: string;
      };
      expect(result.status).toBe("aborted");
      expect(parentController.signal.aborted).toBe(false);
      expect(progress.at(-1)?.phase).toBe("failed");
      const terminal = progress.at(-1);
      if (terminal?.phase === "failed") {
        expect(terminal.status).toBe("aborted");
        expect(terminal.error.message).toBe("Stopped from the host.");
      }
    } finally {
      await runtime.dispose();
    }
  });

  it("continues a child in the same session with its original role policy and budget", async () => {
    const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;
    const previousWorkspace = process.env.VIBEHARNESS_WORKSPACE_ROOT;
    const configDir = await mkdtemp(join(tmpdir(), "vibeharness-child-continue-"));
    const workspace = join(configDir, "workspace");
    await mkdir(workspace);
    process.env.VIBEHARNESS_CONFIG_DIR = configDir;
    process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;

    const runInputs: Array<{
      readonly runId: string;
      readonly sessionId: string;
      readonly message: string;
      readonly model?: string;
      readonly reasoningEffort?: string;
      readonly maxIterations?: number;
      readonly sessionMode?: "default" | "plan" | "goal";
      readonly instructions?: string;
      readonly budget?: {
        readonly maxTokens?: number;
        readonly maxToolCalls?: number;
        readonly deadlineMs?: number;
      };
    }> = [];
    const activeToolSets: Array<readonly string[]> = [];
    const linkedChildren: string[] = [];
    const fakeRuntime = {
      run(input: typeof runInputs[number]) {
        runInputs.push(input);
        activeToolSets.push([
          ...runtime.get(SubagentToolPolicyToken).allowedTools(
            input.sessionId,
            ["read", "write", "exec", "task"],
          ) ?? [],
        ]);
        return (async function* () {
          yield { type: "text_delta", text: `Completed: ${input.message}` };
          yield { type: "done", runId: input.runId };
        })();
      },
      usage() {
        return { inputTokens: 10, outputTokens: 5 };
      },
    } as unknown as AgentRuntime;
    const runtime = await createRuntime({
      plugins: [{
        plugin: subagentRunnerPlugin(fakeRuntime, {
          linkSession: (childSessionId) => {
            linkedChildren.push(childSessionId);
            return () => undefined;
          },
        }),
      }],
    });

    try {
      await saveAgentArchitecture({
        maxDepth: 2,
        maxChildrenPerRun: 2,
        roles: [{
          id: "reviewer",
          name: "Reviewer",
          instructions: "Review only.",
          maxIterations: 37,
          maxTokens: 3_000,
          maxToolCalls: 4,
          deadlineMs: 18 * 60_000,
        }],
      });
      const runner = runtime.get(SubagentRunnerToken);
      const first = await runner.run({
        parentRunId: "parent-run",
        sessionId: "parent-session",
        task: "[vibeharness-role:reviewer]\nInspect this change.",
        model: "openai/gpt-6-luna",
        reasoningEffort: "medium",
        maxIterations: 37,
        depth: 0,
      });
      const childSessionId = first.sessionId!;
      const continuation = `Check one more edge case. ${"context ".repeat(1_050)}`.trimEnd();
      const second = await runner.continueSession!(childSessionId, continuation, {
        model: "deepseek/deepseek-chat",
        reasoningEffort: "high",
        sessionMode: "plan",
      });

      expect(second.sessionId).toBe(childSessionId);
      expect(runInputs).toHaveLength(2);
      expect(runInputs[1]?.message).toBe(continuation);
      expect(runInputs[0]?.model).toBe("openai/gpt-6-luna");
      expect(runInputs[0]?.reasoningEffort).toBe("medium");
      expect(runInputs[1]?.model).toBe("deepseek/deepseek-chat");
      expect(runInputs[1]?.reasoningEffort).toBe("high");
      expect(runInputs[1]?.sessionMode).toBe("plan");
      expect(runInputs[0]?.maxIterations).toBe(37);
      expect(runInputs[1]?.maxIterations).toBe(37);
      expect(runInputs[1]?.instructions).toBe(runInputs[0]?.instructions);
      expect(runInputs[1]?.budget).toBeUndefined();
      expect(runInputs[1]?.runId).not.toBe(runInputs[0]?.runId);
      expect(activeToolSets).toEqual([["read"], ["read"]]);
      expect(activeToolSets[0]).toEqual(activeToolSets[1]);
      expect(activeToolSets[0]).not.toContain("write");
      expect(activeToolSets[0]).not.toContain("task");
      expect(linkedChildren).toEqual([childSessionId, childSessionId]);
      expect(runtime.get(SubagentToolPolicyToken).allowedTools(
        childSessionId,
        ["read", "write", "exec", "task"],
      )).toBeUndefined();
      await expect(runner.continueSession!("unknown-child", "Continue."))
        .rejects.toThrow("role context is unavailable");
    } finally {
      await runtime.dispose();
      if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
      else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
      if (previousWorkspace === undefined) delete process.env.VIBEHARNESS_WORKSPACE_ROOT;
      else process.env.VIBEHARNESS_WORKSPACE_ROOT = previousWorkspace;
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it("restores child role permissions from the session store after runtime recreation", async () => {
    const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;
    const previousWorkspace = process.env.VIBEHARNESS_WORKSPACE_ROOT;
    const configDir = await mkdtemp(join(tmpdir(), "vibeharness-child-restart-"));
    const workspace = join(configDir, "workspace");
    const sessionDirectory = join(configDir, "sessions");
    await mkdir(workspace);
    await mkdir(sessionDirectory);
    process.env.VIBEHARNESS_CONFIG_DIR = configDir;
    process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;

    const inputs: Array<{
      readonly runId: string;
      readonly sessionId: string;
      readonly message: string;
      readonly model?: string;
      readonly reasoningEffort?: string;
      readonly instructions?: string;
      readonly budget?: {
        readonly maxTokens?: number;
        readonly maxToolCalls?: number;
        readonly deadlineMs?: number;
      };
    }> = [];
    let activeRuntime = {} as AgentRuntime;
    const fakeRuntime = {
      run(input: typeof inputs[number]) {
        inputs.push(input);
        return (async function* () {
          expect(activeRuntime.get(SubagentToolPolicyToken).allowedTools(
            input.sessionId,
            ["read", "write", "exec", "task"],
          )).toEqual(new Set(["read"]));
          yield { type: "text_delta", text: `Finished ${input.message}` };
          yield { type: "done", runId: input.runId };
        })();
      },
      usage() {
        return { inputTokens: 2, outputTokens: 1 };
      },
    } as unknown as AgentRuntime;
    const createHost = async (): Promise<AgentRuntime> => createRuntime({
      plugins: [
        {
          plugin: definePlugin({
            name: "test.session-directory",
            version: "1.0.0",
            provides: [SessionDirectoryToken],
          }, (context) => {
            context.provide(SessionDirectoryToken, sessionDirectory);
          }),
        },
        { plugin: subagentRunnerPlugin(fakeRuntime) },
      ],
    });

    try {
      await saveAgentArchitecture({
        maxDepth: 2,
        maxChildrenPerRun: 2,
        roles: [{
          id: "reviewer",
          name: "Reviewer",
          instructions: "Review only.",
          maxTokens: 3_000,
          maxToolCalls: 4,
          deadlineMs: 18 * 60_000,
        }],
      });
      activeRuntime = await createHost();
      const first = await activeRuntime.get(SubagentRunnerToken).run({
        parentRunId: "parent-run",
        parentCallId: "delegate-1",
        sessionId: "parent-session",
        task: "[vibeharness-role:reviewer]\nInspect the patch.",
        model: "openai/gpt-6-luna",
        reasoningEffort: "medium",
        depth: 0,
      });
      const original = inputs[0];
      expect(await readChildContext(sessionDirectory, first.sessionId!)).toMatchObject({
        parentCallId: "delegate-1",
        task: "Inspect the patch.",
        model: "openai/gpt-6-luna",
        reasoningEffort: "medium",
        runs: [{ status: "completed", runId: first.runId }],
      });
      await activeRuntime.dispose();

      activeRuntime = await createHost();
      const restored = activeRuntime.get(SubagentRunnerToken);
      expect(restored.isChildSession?.(first.sessionId!)).toBe(true);
      const continued = await restored.continueSession!(first.sessionId!, "Check cancellation paths.");

      expect(continued.sessionId).toBe(first.sessionId);
      expect(inputs).toHaveLength(2);
      expect(inputs[1]?.instructions).toBe(original?.instructions);
      expect(inputs[1]?.model).toBe("openai/gpt-6-luna");
      expect(inputs[1]?.reasoningEffort).toBe("medium");
      expect(inputs[1]?.budget).toBeUndefined();
      expect(inputs[1]?.message).toBe("Check cancellation paths.");
    } finally {
      await activeRuntime?.dispose();
      if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
      else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
      if (previousWorkspace === undefined) delete process.env.VIBEHARNESS_WORKSPACE_ROOT;
      else process.env.VIBEHARNESS_WORKSPACE_ROOT = previousWorkspace;
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it("starts background children independently and returns their result through wait", async () => {
    const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;
    const previousWorkspace = process.env.VIBEHARNESS_WORKSPACE_ROOT;
    const configDir = await mkdtemp(join(tmpdir(), "vibeharness-child-background-"));
    const workspace = join(configDir, "workspace");
    const sessionDirectory = join(configDir, "sessions");
    await mkdir(workspace);
    await mkdir(sessionDirectory);
    process.env.VIBEHARNESS_CONFIG_DIR = configDir;
    process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;

    let releaseChild = (): void => {};
    const childGate = new Promise<void>((resolve) => { releaseChild = resolve; });
    let childSignal: AbortSignal | undefined;
    let runtime!: AgentRuntime;
    const fakeRuntime = {
      run(input: { readonly runId: string; readonly signal?: AbortSignal }) {
        childSignal = input.signal;
        return (async function* () {
          await childGate;
          if (input.signal?.aborted) throw input.signal.reason;
          yield { type: "text_delta", text: "Background report complete." };
          yield { type: "done", runId: input.runId };
        })();
      },
      usage() {
        return { inputTokens: 8, outputTokens: 2 };
      },
    } as unknown as AgentRuntime;
    runtime = await createRuntime({
      plugins: [
        {
          plugin: definePlugin({
            name: "test.background-session-directory",
            version: "1.0.0",
            provides: [SessionDirectoryToken],
          }, (context) => {
            context.provide(SessionDirectoryToken, sessionDirectory);
          }),
        },
        { plugin: subagentRunnerPlugin(fakeRuntime) },
      ],
    });
    const parentController = new AbortController();

    try {
      await saveAgentArchitecture({
        maxDepth: 2,
        maxChildrenPerRun: 4,
        roles: [{
          id: "general",
          name: "General",
          instructions: "Complete the task.",
          maxTokens: 3_000,
          maxToolCalls: 4,
        }],
      });
      const runner = runtime.get(SubagentRunnerToken);
      const started = await runner.run({
        parentRunId: "parent-run",
        parentCallId: "background-call-1",
        sessionId: "parent-session",
        task: "Collect a background report.",
        depth: 0,
        background: true,
      }, { signal: parentController.signal });
      expect(started.status).toBe("running");
      expect(started.sessionId).toMatch(/^subagent-/);
      const childSessionId = started.sessionId!;
      const deadline = Date.now() + 2_000;
      while (!runner.isChildSession?.(childSessionId) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      expect(runner.isChildSession?.(childSessionId)).toBe(true);
      expect(childSignal?.aborted).toBe(false);
      parentController.abort(new DOMException("Parent stopped", "AbortError"));
      expect(childSignal?.aborted).toBe(false);

      await expect(runner.waitFor!(childSessionId, {
        parentSessionId: "another-parent",
        timeoutMs: 0,
      })).rejects.toThrow("background child Agent");
      expect(await runner.waitFor!(childSessionId, {
        parentSessionId: "parent-session",
        timeoutMs: 0,
      })).toMatchObject({ status: "running", sessionId: childSessionId });

      releaseChild();
      const completed = await runner.waitFor!(childSessionId, {
        parentSessionId: "parent-session",
        timeoutMs: 5_000,
      });
      expect(completed).toMatchObject({
        status: "completed",
        sessionId: childSessionId,
        summary: "Background report complete.",
      });
      expect((await readChildContext(sessionDirectory, childSessionId))?.runs[0])
        .toMatchObject({ background: true, status: "completed" });
    } finally {
      releaseChild();
      await runtime.dispose();
      if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
      else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
      if (previousWorkspace === undefined) delete process.env.VIBEHARNESS_WORKSPACE_ROOT;
      else process.env.VIBEHARNESS_WORKSPACE_ROOT = previousWorkspace;
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it("enforces a hard nesting limit even when children request more children", async () => {
    let runtime: AgentRuntime;
    let depthError = "";

    const fakeRuntime = {
      run(input: { readonly runId?: string; readonly sessionId: string; readonly message: string }) {
        return (async function* () {
          const runner = runtime.get(SubagentRunnerToken);
          if (input.message === "root task") {
            await runner.run({
              parentRunId: input.runId!,
              sessionId: input.sessionId,
              task: "nested task",
              depth: 0,
            });
          } else if (input.message === "nested task") {
            try {
              await runner.run({
                parentRunId: input.runId!,
                sessionId: input.sessionId,
                task: "third-level task",
                depth: 0,
              });
            } catch (error) {
              depthError = error instanceof Error ? error.message : String(error);
            }
          }
          yield { type: "text_delta", text: `${input.message} complete` };
        })();
      },
      usage() {
        return { inputTokens: 1, outputTokens: 1 };
      },
    } as unknown as AgentRuntime;

    runtime = await createRuntime({ plugins: [{ plugin: subagentRunnerPlugin(fakeRuntime) }] });
    try {
      const result = await runtime.get(SubagentRunnerToken).run({
        parentRunId: "top-level-run",
        sessionId: "parent-session",
        task: "root task",
        depth: 0,
      });
      expect(result.summary).toContain("root task complete");
      expect(depthError).toContain("maximum depth: 2");
    } finally {
      await runtime.dispose();
    }
  });

  it("runs a child in an isolated session and returns its report to the parent", async () => {
    const sessionDirectory = await mkdtemp(join(tmpdir(), "vibeharness-child-trace-"));
    const model: ModelProvider = {
      id: "subagent-test-model",
      async listModels() {
        return [{ id: "test", displayName: "Test", provider: this.id, supportsTools: true }];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: "Test", provider: this.id, supportsTools: true };
      },
      async *generate(request) {
        if (request.instructions?.includes("delegated child Agent")) {
          yield { type: "text_delta", text: "Child report from an isolated run." };
          yield { type: "done", stopReason: "end_turn" };
          return;
        }
        if (request.messages.some((message) => message.role === "tool" && message.name === "task")) {
          yield { type: "text_delta", text: "Parent incorporated the delegated report." };
          yield { type: "done", stopReason: "end_turn" };
          return;
        }
        yield {
          type: "tool_call",
          id: "delegate-1",
          name: "task",
          arguments: { task: "Inspect a focused part of the work and report." },
        };
        yield { type: "done", stopReason: "tool_use" };
      },
    };

    const runtime = await createRuntime({
      plugins: [
        { plugin: createToolCatalog({ name: "subagent-test.catalog", version: "1" }) },
        { plugin: createSessionStore({ name: "subagent-test.sessions", version: "1" }) },
        {
          plugin: definePlugin({
            name: "subagent-test.session-directory",
            version: "1",
            provides: [SessionDirectoryToken],
          }, (context) => {
            context.provide(SessionDirectoryToken, sessionDirectory);
          }),
        },
        {
          plugin: createContextWindow({ name: "subagent-test.context", version: "1" }),
          config: { maxMessages: 80 },
        },
        {
          plugin: definePlugin({
            name: "subagent-test.model",
            version: "1",
            provides: [ModelProviderToken],
          }, (context) => {
            context.provide(ModelProviderToken, model);
          }),
        },
        { plugin: reactLoop, config: {} },
      ],
    });

    try {
      const progress: SubagentProgressEvent[] = [];
      await runtime.addPlugin(subagentRunnerPlugin(runtime, {
        onProgress: (event) => progress.push(event),
      }));
      await runtime.addPlugin(taskTool);
      const events = [];
      for await (const event of runtime.run({ sessionId: "parent-session", message: "delegate this" })) {
        events.push(event);
      }

      const childResult = events.find((event) => event.type === "tool_result" && event.tool === "task");
      expect(childResult?.type).toBe("tool_result");
      if (childResult?.type === "tool_result") {
        expect(childResult.result).toContain("Child report from an isolated run.");
        const childSessionId = /Child session: (subagent-[^\s]+)/.exec(childResult.result)?.[1];
        expect(childSessionId).toBeDefined();
        const childSession = childSessionId ? await runtime.get(SessionStoreToken).get(childSessionId) : undefined;
        expect(childSession?.id).not.toBe("parent-session");
        expect(childSession?.messages.some((message) => message.content.includes("Child report from an isolated run."))).toBe(true);
        expect(await readPersistentSessionTraceId(sessionDirectory, childSessionId!))
          .toBe("parent-session");
      }

      expect(await runtime.get(SessionStoreToken).get("parent-session")).toBeDefined();
      expect(events.some((event) => event.type === "text_delta" && event.text.includes("Parent incorporated"))).toBe(true);
      expect(progress[0]?.phase).toBe("started");
      expect(progress.at(-1)?.phase).toBe("completed");
      expect(progress.some((event) => event.phase === "event" && event.event.type === "text_delta")).toBe(true);
      const completed = progress.at(-1);
      expect(completed?.phase).toBe("completed");
      if (completed?.phase === "completed") {
        expect(completed.summary).toContain("Child report from an isolated run.");
        expect(completed.toolCalls).toBe(0);
        expect(completed.usage).toBeDefined();
        expect(completed.usage).toHaveProperty("inputTokens");
        expect(completed.usage).toHaveProperty("outputTokens");
      }
    } finally {
      try {
        await runtime.dispose();
      } finally {
        await rm(sessionDirectory, { recursive: true, force: true });
      }
    }
  });

  it("returns a host-verified failure result when a child run errors", async () => {
    const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;
    const previousWorkspace = process.env.VIBEHARNESS_WORKSPACE_ROOT;
    const configDir = await mkdtemp(join(tmpdir(), "vibeharness-child-failure-"));
    process.env.VIBEHARNESS_CONFIG_DIR = configDir;
    process.env.VIBEHARNESS_WORKSPACE_ROOT = configDir;
    let runtime: AgentRuntime;
    const fakeRuntime = {
      run() {
        return (async function* () {
          yield { type: "text_delta", text: "Partial work before failure." };
          yield { type: "error", error: new Error("child provider failed") };
        })();
      },
      usage() {
        return { inputTokens: 2, outputTokens: 3 };
      },
    } as unknown as AgentRuntime;

    const progress: SubagentProgressEvent[] = [];
    runtime = await createRuntime({
      plugins: [{ plugin: subagentRunnerPlugin(fakeRuntime, {
        onProgress: (event) => progress.push(event),
      }) }],
    });
    try {
      await saveAgentArchitecture({
        maxDepth: 1,
        maxChildrenPerRun: 2,
        roles: [{
          id: "implementer",
          name: "实现者",
          instructions: "Implement the assigned change.",
          maxTokens: 10_000,
          maxToolCalls: 8,
        }],
      });
      const result = await runtime.get(SubagentRunnerToken).run({
        parentRunId: "failure-parent",
        sessionId: "failure-session",
        task: "[vibeharness-role:implementer]\nImplement a small change.",
        depth: 0,
      });

      const childResult = (result as typeof result & { readonly childResult?: {
        readonly status: string;
        readonly summary: string;
      } }).childResult;
      expect(childResult?.status).toBe("failed");
      expect(childResult?.summary).toBe("child provider failed");
      expect(result.summary).toContain("Partial work before failure.");
      expect(progress.some((event) => event.phase === "failed")).toBe(true);
      expect(progress.some((event) => event.phase === "completed")).toBe(false);
    } finally {
      await runtime.dispose();
      if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
      else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
      if (previousWorkspace === undefined) delete process.env.VIBEHARNESS_WORKSPACE_ROOT;
      else process.env.VIBEHARNESS_WORKSPACE_ROOT = previousWorkspace;
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it("loads updated role instructions and delegation limits without rebuilding the runtime", async () => {
    const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;
    const previousWorkspace = process.env.VIBEHARNESS_WORKSPACE_ROOT;
    const configDir = await mkdtemp(join(tmpdir(), "vibeharness-architecture-"));
    process.env.VIBEHARNESS_CONFIG_DIR = configDir;
    process.env.VIBEHARNESS_WORKSPACE_ROOT = process.cwd();

    let runtime: AgentRuntime;
    let childMessage = "";
    let childInstructions = "";
    let childTools: string[] = [];
    let childMaxIterations: number | undefined;
    let childBudget: { readonly maxTokens?: number | null; readonly maxToolCalls?: number | null; readonly deadlineMs?: number | null } | undefined;
    const fakeRuntime = {
      run(input: { readonly runId?: string; readonly sessionId: string; readonly message: string; readonly instructions?: string; readonly maxIterations?: number; readonly budget?: typeof childBudget }) {
        childMessage = input.message;
        childInstructions = input.instructions ?? "";
        childMaxIterations = input.maxIterations;
        childBudget = input.budget;
        childTools = [...runtime.get(SubagentToolPolicyToken).allowedTools(
          input.sessionId,
          ["read", "write", "exec"],
        ) ?? []];
        return (async function* () {
          yield { type: "text_delta", text: "Configured child report." };
        })();
      },
      usage() {
        return { inputTokens: 0, outputTokens: 0 };
      },
    } as unknown as AgentRuntime;

    const workspace = join(configDir, "workspace");
    await mkdir(workspace, { recursive: true });
    runtime = await createRuntime({
      plugins: [
        { plugin: workflowSessions, config: { workspaceRoot: workspace } },
        { plugin: subagentRunnerPlugin(fakeRuntime) },
      ],
    });
    try {
      await saveAgentArchitecture({
        maxDepth: 0,
        maxChildrenPerRun: 0,
        roles: [{
          id: "reviewer",
          name: "代码审查员",
          instructions: "检查风险并给出可复现证据。",
          maxTokens: 10_000,
          maxToolCalls: 8,
        }],
      });
      const workflow = createWorkflowSeed();
      await saveWorkflowDocument({
        ...workflow,
        nodes: [
          ...workflow.nodes.map((node) => node.id === "main"
            ? {
                ...node,
                data: {
                  ...node.data,
                  maxDepth: null,
                  maxChildrenPerRun: null,
                },
              }
            : node.id === "reviewer"
              ? {
                  ...node,
                  data: {
                    ...node.data,
                    name: "代码审查员",
                    systemPrompt: "Use the graph's review rubric.",
                    tools: ["read", "write"],
                    maxIterations: 42,
                    maxTokens: null,
                    maxToolCalls: null,
                    deadlineMs: null,
                  },
                }
              : node),
          {
            id: "custom-role",
            type: "role",
            data: {
              id: "custom-role",
              name: "快速修复",
              role: "custom",
              systemPrompt: "Make a focused patch and report the evidence.",
              tools: ["read"],
              maxIterations: 0,
              maxTokens: 8_000,
              maxToolCalls: 6,
            },
          },
        ],
      }, workspace, "standard");

      const result = await runtime.get(SubagentRunnerToken).run({
        parentRunId: "configured-parent",
        sessionId: "configured-session",
        task: "[vibeharness-role:reviewer]\n检查改动",
        depth: 0,
      });

      expect(result.summary).toContain("Configured child report.");
      expect(childMessage).toBe("检查改动");
      expect(childInstructions).toContain("代码审查员");
      expect(childInstructions).toContain("Use the graph's review rubric.");
      expect(childInstructions).not.toContain("检查风险并给出可复现证据");
      expect(childTools).toEqual(["read"]);
      expect(childMaxIterations).toBe(42);
      expect(childBudget).toBeUndefined();

      childMessage = "";
      childInstructions = "";
      childTools = [];
      childMaxIterations = undefined;
      const customResult = await runtime.get(SubagentRunnerToken).run({
        parentRunId: "custom-role-parent",
        sessionId: "configured-session",
        task: "[vibeharness-role:custom]\n实现快速修复",
        depth: 0,
      });

      expect(customResult.summary).toContain("Configured child report.");
      expect(childMessage).toBe("实现快速修复");
      expect(childInstructions).toContain("快速修复");
      expect(childInstructions).toContain("Make a focused patch and report the evidence.");
      expect(childInstructions).not.toContain("检查风险并给出可复现证据");
      expect(childTools).toEqual(["read"]);
      expect(childMaxIterations === 0).toBe(true);
      expect(childBudget).toBeUndefined();

    } finally {
      await runtime.dispose();
      if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
      else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
      if (previousWorkspace === undefined) delete process.env.VIBEHARNESS_WORKSPACE_ROOT;
      else process.env.VIBEHARNESS_WORKSPACE_ROOT = previousWorkspace;
      await rm(configDir, { recursive: true, force: true });
    }
  });

  it("forks context-inheriting child sessions without restricting tools to read-only", async () => {
    const sessionDirectory = await mkdtemp(join(tmpdir(), "vibeharness-fork-child-"));
    const linkedSessions: Array<{ child: string; parent: string }> = [];
    const seenMessages: string[][] = [];
    const model: ModelProvider = {
      id: "fork-test-model",
      async listModels() {
        return [{ id: "test", displayName: "Test", provider: this.id, supportsTools: true }];
      },
      async resolveModel(modelId) {
        return { id: modelId, displayName: "Test", provider: this.id, supportsTools: true };
      },
      async *generate(request) {
        seenMessages.push(request.messages.map((item) => `${item.role}:${item.content}`));
        yield { type: "text_delta", text: "Side chat done." };
        yield { type: "done", stopReason: "end_turn" };
      },
    };
    const runtime = await createRuntime({
      plugins: [
        { plugin: createToolCatalog({ name: "fork-test.catalog", version: "1" }) },
        { plugin: createSessionStore({ name: "fork-test.sessions", version: "1" }) },
        {
          plugin: definePlugin({
            name: "fork-test.session-directory",
            version: "1",
            provides: [SessionDirectoryToken],
          }, (context) => {
            context.provide(SessionDirectoryToken, sessionDirectory);
          }),
        },
        {
          plugin: createContextWindow({ name: "fork-test.context", version: "1" }),
          config: { maxMessages: 80 },
        },
        {
          plugin: definePlugin({
            name: "fork-test.model",
            version: "1",
            provides: [ModelProviderToken],
          }, (context) => {
            context.provide(ModelProviderToken, model);
          }),
        },
        { plugin: reactLoop, config: {} },
      ],
    });
    try {
      await runtime.addPlugin(subagentRunnerPlugin(runtime, {
        linkSession(child, parent) {
          linkedSessions.push({ child, parent });
          return () => undefined;
        },
      }));
      const sessions = runtime.get(SessionStoreToken);
      await sessions.append("parent-fork", { role: "user", content: "Parent context message" });
      await sessions.append("parent-fork", { role: "assistant", content: "Parent reply" });
      // Pending unbalanced tool call should be excluded when forking.
      await sessions.append("parent-fork", {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "pending-call", name: "read", arguments: {} }],
      });

      const runner = runtime.get(SubagentRunnerToken);
      const forked = await runner.forkChildSession!({
        parentSessionId: "parent-fork",
        roleId: "sidechat",
        roleName: "Side chat",
      });
      expect(runner.isChildSession?.(forked.sessionId)).toBe(true);
      expect(runner.parentSessionId?.(forked.sessionId)).toBe("parent-fork");

      const continuation = await runner.continueSession!(forked.sessionId, "Edit something");
      expect(continuation.summary).toContain("Side chat done.");
      expect(linkedSessions).toEqual([{ child: forked.sessionId, parent: "parent-fork" }]);
      expect(seenMessages[0]?.some((line) => line.includes("Parent context message"))).toBe(true);
      expect(seenMessages[0]?.some((line) => line.includes("Parent reply"))).toBe(true);
      expect(seenMessages[0]?.some((line) => line.trim() === "assistant:")).toBe(false);

      // Verify sidechat role allows non-read-only tools when toolPolicy is active.
      const toolPolicy = runtime.get(SubagentToolPolicyToken);
      toolPolicy.begin(forked.sessionId, "sidechat");
      try {
        expect(toolPolicy.blockReason(forked.sessionId, "write", {})).toBeUndefined();
        expect(toolPolicy.blockReason(forked.sessionId, "exec", {})).toBeUndefined();
      } finally {
        toolPolicy.finish(forked.sessionId);
      }
    } finally {
      await runtime.dispose().catch(() => undefined);
      await rm(sessionDirectory, { recursive: true, force: true });
    }
  });
});
