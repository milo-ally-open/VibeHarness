import { definePlugin } from "@vibeharness/system";
import { AgentLoopToken, type AgentCapabilities, type AgentEvent, type AgentInput, type AgentLoop } from "@vibeharness/loop";
import { ContextManagerToken, SessionStoreToken } from "@vibeharness/context";
import { ModelProviderToken, type ConversationMessage, type ModelEvent, type ModelToolCall } from "@vibeharness/model";
import { ToolCatalogToken } from "@vibeharness/tool";
import { z } from "zod";

const configSchema = z.object({
  maxIterations: z.number().int().min(1).max(64).default(10),
  instructions: z.string().default("You are a coding agent. Use task tools only in the user workspace. Use spec to inspect tool interfaces and recent outcomes. Use enhance only for structured changes supported by a tool's own ToolProgram; never treat workspace tools as a way to modify the Agent implementation."),
});
type ReactLoopConfig = z.infer<typeof configSchema>;

function toolsForModel(runtime: AgentCapabilities) {
  return [...runtime.tools.list("task"), ...runtime.metaTools.list("meta")].map((tool) => ({
    name: tool.definition.name,
    description: tool.definition.description,
    jsonSchema: z.toJSONSchema(tool.definition.inputSchema) as Readonly<Record<string, unknown>>,
  }));
}

export const reactLoopPlugin = definePlugin<ReactLoopConfig>({
  name: "@vibeharness/vibe-coder-agent.react-loop",
  version: "0.1.0",
  configSchema,
  inject: [ModelProviderToken, ToolCatalogToken, SessionStoreToken, ContextManagerToken],
  provides: [AgentLoopToken],
}, (context) => {
  const activeRuns = new Map<string, AbortController>();
  const activeSessions = new Set<string>();
  const loop: AgentLoop = {
    id: "react",
    run(input, runtime) {
      return execute(input, runtime);
    },
    async cancel(runId) {
      activeRuns.get(runId)?.abort(new DOMException("Run cancelled.", "AbortError"));
    },
    async dispose() {
      for (const controller of activeRuns.values()) controller.abort(new DOMException("Agent loop disposed.", "AbortError"));
    },
  };

  async function* execute(input: AgentInput, runtime: AgentCapabilities): AsyncIterable<AgentEvent> {
    const release = context.acquireOperation();
    const runId = input.runId ?? crypto.randomUUID();
    const controller = new AbortController();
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
      await runtime.sessions.getOrCreate(input.sessionId);
      await runtime.sessions.append(input.sessionId, { role: "user", content: input.message });
      const maxIterations = input.maxIterations ?? context.config.maxIterations;
      let completed = false;

      for (let iteration = 1; iteration <= maxIterations; iteration++) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Run cancelled.", "AbortError");
        yield { type: "iteration", index: iteration };
        const session = await runtime.sessions.getOrCreate(input.sessionId);
        const prepared = await runtime.context.prepare({
          session,
          messages: session.messages,
          instructions: input.instructions ?? context.config.instructions,
          tools: toolsForModel(runtime),
          ...(input.model === undefined ? {} : { model: input.model }),
          signal: controller.signal,
          metadata: { runId, iteration },
        });
        const text: string[] = [];
        const toolCalls: ModelToolCall[] = [];
        let sawDone = false;
        const request = {
          messages: prepared.messages,
          tools: prepared.tools,
          ...(prepared.model === undefined ? {} : { model: prepared.model }),
          instructions: prepared.instructions,
        };

        for await (const event of runtime.model.generate(request, { signal: controller.signal })) {
          if (event.type === "text_delta") {
            text.push(event.text);
            yield { type: "text_delta", text: event.text };
          } else if (event.type === "tool_call") {
            toolCalls.push({ id: event.id, name: event.name, arguments: event.arguments });
          } else if (event.type === "error") {
            throw event.error;
          } else if (event.type === "done") {
            sawDone = true;
          }
        }
        if (!sawDone) throw new Error("Model stream ended before its completion event.");
        const assistantText = text.join("");
        await runtime.sessions.append(input.sessionId, {
          role: "assistant",
          content: assistantText,
          ...(toolCalls.length === 0 ? {} : { toolCalls }),
        });

        if (toolCalls.length === 0) {
          completed = true;
          yield { type: "done", runId };
          return;
        }

        for (const call of toolCalls) {
          if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Run cancelled.", "AbortError");
          yield { type: "tool_start", tool: call.name, callId: call.id };
          const surface = runtime.metaTools.list("meta").some((tool) => tool.definition.name === call.name) ? "meta" : "task";
          const result = await runtime.tools.execute(call.name, call.arguments, {
            runId,
            sessionId: input.sessionId,
            signal: controller.signal,
          }, surface);
          await runtime.sessions.append(input.sessionId, {
            role: "tool",
            name: call.name,
            toolCallId: call.id,
            content: result.content,
            ...(result.isError === undefined ? {} : { isError: result.isError }),
          });
          yield { type: "tool_result", tool: call.name, callId: call.id, result: result.content, ...(result.isError === undefined ? {} : { isError: result.isError }) };
        }
      }
      if (!completed) throw new Error(`Agent reached its ${maxIterations}-iteration limit.`);
    } catch (error) {
      yield { type: "error", error: error instanceof Error ? error : new Error(String(error)) };
    } finally {
      input.signal?.removeEventListener("abort", forwardAbort);
      activeRuns.delete(runId);
      activeSessions.delete(input.sessionId);
      release();
    }
  }

  context.provide(AgentLoopToken, loop);
  return () => loop.dispose();
});
