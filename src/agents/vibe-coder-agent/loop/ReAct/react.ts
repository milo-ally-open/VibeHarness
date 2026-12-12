import {
  AgentLoopToken,
  ContextManagerToken,
  ModelProviderToken,
  SessionStoreToken,
  ToolCatalogToken,
  definePlugin,
  type AgentCapabilities,
  type AgentEventPayload,
  type AgentInput,
  type AgentLoop,
  type ConversationMessage,
  type ModelEvent,
  type ModelToolCall,
} from "@vibeharness/sdk";
import { z } from "zod";
import { SteeringQueueToken } from "../Steering/steeringQueue.js";

const configSchema = z.object({
  maxIterations: z.number().int().min(1).max(64).default(10),
  instructions: z.string().default("You are a coding agent. Use task tools only in the user workspace. Delegate independent or substantial work with task when useful. Use spec to inspect tool interfaces and recent outcomes. Use enhance only for structured changes supported by a tool's own ToolProgram; never treat workspace tools as a way to modify the Agent implementation."),
});
type ReactLoopConfig = z.infer<typeof configSchema>;

function toolsForModel(runtime: AgentCapabilities) {
  return [...runtime.tools.list("task"), ...runtime.metaTools.list("meta")].map((tool) => ({
    name: tool.definition.name,
    description: tool.definition.description,
    jsonSchema: z.toJSONSchema(tool.definition.inputSchema) as Readonly<Record<string, unknown>>,
  }));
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

export const reactLoop = definePlugin<ReactLoopConfig>({
  name: "@vibeharness/agent.react-loop",
  version: "0.1.0",
  configSchema,
  inject: [ModelProviderToken, ToolCatalogToken, SessionStoreToken, ContextManagerToken, SteeringQueueToken],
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

  async function* execute(input: AgentInput, runtime: AgentCapabilities): AsyncIterable<AgentEventPayload> {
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
        let assistantMetadata: Readonly<Record<string, unknown>> | undefined;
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
            assistantMetadata = event.metadata;
          }
        }
        if (!sawDone) throw new Error("Model stream ended before its completion event.");
        const assistantText = text.join("");
        await runtime.sessions.append(input.sessionId, {
          role: "assistant",
          content: assistantText,
          ...(toolCalls.length === 0 ? {} : { toolCalls }),
          ...(assistantMetadata === undefined ? {} : { metadata: assistantMetadata }),
        });

        if (toolCalls.length === 0) {
          const steer = context.get(SteeringQueueToken).takeNext(input.sessionId);
          if (steer !== undefined) {
            await runtime.sessions.append(input.sessionId, {
              role: "user",
              content: steer,
            });
            continue;
          }
          completed = true;
          yield { type: "done", runId };
          return;
        }

        const executeToolCall = async (call: ModelToolCall) => {
          const catalog = catalogForTool(runtime, call.name);

          try {
            return await catalog.execute(call.name, call.arguments, {
              runId,
              sessionId: input.sessionId,
              signal: controller.signal,
            });
          } catch (error) {
            return {
              content: error instanceof Error ? error.message : String(error),
              isError: true,
            };
          }
        };

        const abortedToolResult = () => ({
          content: "Tool call not executed: the turn was aborted.",
          isError: true,
        });

        const appendToolResult = async (
          call: ModelToolCall,
          result: Awaited<ReturnType<typeof executeToolCall>>,
        ): Promise<AgentEventPayload> => {
          await runtime.sessions.append(input.sessionId, {
            role: "tool",
            name: call.name,
            toolCallId: call.id,
            content: result.content,
            ...(result.isError === undefined ? {} : { isError: result.isError }),
          });
          return {
            type: "tool_result",
            tool: call.name,
            callId: call.id,
            result: result.content,
            ...(result.isError === undefined ? {} : { isError: result.isError }),
          };
        };

        if (toolCalls.length > 1 && canRunTogether(runtime, toolCalls)) {
          for (const call of toolCalls) {
            if (controller.signal.aborted) break;
            yield { type: "tool_start", tool: call.name, callId: call.id };
          }

          const results = controller.signal.aborted
            ? toolCalls.map(() => abortedToolResult())
            : await Promise.all(toolCalls.map(executeToolCall));
          for (const [index, call] of toolCalls.entries()) {
            yield await appendToolResult(call, results[index]!);
          }
        } else {
          for (const call of toolCalls) {
            if (controller.signal.aborted) {
              yield await appendToolResult(call, abortedToolResult());
              continue;
            }

            yield { type: "tool_start", tool: call.name, callId: call.id };
            yield await appendToolResult(call, await executeToolCall(call));
          }
        }
      }
      if (!completed) throw new Error(`Agent reached its ${maxIterations}-iteration limit.`);
    } catch (error) {
      yield { type: "error", error: error instanceof Error ? error : new Error(String(error)) };
    } finally {
      input.signal?.removeEventListener("abort", forwardAbort);
      activeRuns.delete(runId);
      activeSessions.delete(input.sessionId);
      context.get(SteeringQueueToken).finish(input.sessionId);
      release();
    }
  }

  context.provide(AgentLoopToken, loop);
  return () => loop.dispose();
});
