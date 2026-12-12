import { describe, expect, it } from "bun:test";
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
import { reactLoop } from "./loop/ReAct.js";
import { subagentRunnerPlugin } from "./Subagents.js";
import { taskTool } from "./tools/Task.js";

describe("subagent delegation", () => {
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
      await runtime.addPlugin(subagentRunnerPlugin(runtime));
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
      }

      expect(await runtime.get(SessionStoreToken).get("parent-session")).toBeDefined();
      expect(events.some((event) => event.type === "text_delta" && event.text.includes("Parent incorporated"))).toBe(true);
    } finally {
      await runtime.dispose();
    }
  });
});
