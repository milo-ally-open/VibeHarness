import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";
import type { ModelProvider } from "@vibeharness/model";
import type { ToolCatalog } from "@vibeharness/tool";
import type { ContextManager, SessionStore } from "@vibeharness/context";

export interface AgentInput {
  readonly sessionId: string;
  readonly message: string;
  readonly runId?: string;
  readonly model?: string;
  readonly instructions?: string;
  readonly maxIterations?: number;
  readonly signal?: AbortSignal;
}

export interface AgentCapabilities {
  readonly model: ModelProvider;
  /** User workspace tools; never includes meta tools. */
  readonly tools: ToolCatalog;
  /** Separately authorized meta-cognition/evolution surface. */
  readonly metaTools: ToolCatalog;
  readonly sessions: SessionStore;
  readonly context: ContextManager;
}

export type AgentEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "tool_start"; readonly tool: string; readonly callId: string }
  | { readonly type: "tool_result"; readonly tool: string; readonly callId: string; readonly result: string; readonly isError?: boolean }
  | { readonly type: "iteration"; readonly index: number }
  | { readonly type: "done"; readonly runId: string }
  | { readonly type: "error"; readonly error: Error };

export interface AgentLoop {
  readonly id: string;
  run(input: AgentInput, runtime: AgentCapabilities): AsyncIterable<AgentEvent>;
  cancel(runId: string): Promise<void>;
  dispose(): Promise<void>;
}

export const AgentLoopToken: ServiceToken<AgentLoop> = createServiceToken("agent.loop");
