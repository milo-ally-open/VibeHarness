import type { ZodType } from "zod";
import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";

export interface ToolDefinition<Args = unknown> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ZodType<Args>;
  readonly timeoutMs?: number;
  readonly permissions?: readonly string[];
  readonly surface?: ToolSurface;
  readonly taskWorkspace?: boolean;
}

export interface ToolResult {
  readonly content: string;
  readonly isError?: boolean;
}

export interface ToolExecutionContext {
  readonly runId: string;
  readonly sessionId: string;
  readonly signal?: AbortSignal;
}

export interface ToolProgramDescription {
  readonly toolId: string;
  readonly version: string;
  readonly capabilities: readonly string[];
  readonly constraints: readonly string[];
}

export interface ToolProgramCandidate<State = unknown> {
  readonly toolId: string;
  readonly baseVersion: string;
  readonly candidateVersion: string;
  /** Tool-owned structured state. Must never contain source paths or source text. */
  readonly state: State;
}

export interface ToolProgram<State = unknown, Change = unknown> {
  describe(): ToolProgramDescription;
  inspect(): State;
  propose(change: Change): Promise<ToolProgramCandidate<State>> | ToolProgramCandidate<State>;
  validate(candidate: ToolProgramCandidate<State>): Promise<{ readonly valid: boolean; readonly issues: readonly string[] }> | { readonly valid: boolean; readonly issues: readonly string[] };
}

export interface Tool<Args = unknown> {
  readonly id: string;
  readonly definition: ToolDefinition<Args>;
  readonly program: ToolProgram;
  /** @internal System commit hook; never exposed as a model tool argument. */
  readonly commitCandidate?: (candidate: ToolProgramCandidate) => Promise<void> | void;
  execute(args: Args, context: ToolExecutionContext): Promise<ToolResult>;
}

export type ToolSurface = "task" | "meta";

export interface ToolCatalog {
  register<Args>(tool: Tool<Args>, owner?: ToolRegistrationOwner): { dispose(): void };
  list(surface?: ToolSurface): readonly Tool<unknown>[];
  replace<Args>(name: string, candidate: Tool<Args>, owner?: ToolRegistrationOwner): Promise<void>;
  execute(name: string, args: unknown, context: ToolExecutionContext, surface?: ToolSurface): Promise<ToolResult>;
  observations(limit?: number): readonly ToolObservation[];
}

export interface ToolObservation {
  readonly toolId: string;
  readonly runId: string;
  readonly succeeded: boolean;
  readonly summary: string;
  readonly at: Date;
}

export interface ToolRegistrationOwner {
  readonly pluginName: string;
  readonly instanceId: string;
  readonly isActive: () => boolean;
}

export const ToolCatalogToken: ServiceToken<ToolCatalog> = createServiceToken("tool.catalog");
