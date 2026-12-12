import type { ServiceToken } from "@vibeharness/system";
import { createServiceToken } from "@vibeharness/system";

export type MessageRole = "system" | "developer" | "user" | "assistant" | "tool";

export interface ModelToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

export interface ConversationMessage {
  readonly role: MessageRole;
  readonly content: string;
  readonly name?: string;
  readonly toolCallId?: string;
  readonly toolCalls?: readonly ModelToolCall[];
  readonly isError?: boolean;
}

export interface ModelInfo {
  readonly id: string;
  readonly displayName: string;
  readonly provider: string;
}

export interface ModelToolSpec {
  readonly name: string;
  readonly description: string;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
}

export interface ModelRequest {
  readonly model?: string;
  readonly instructions?: string;
  readonly messages: readonly ConversationMessage[];
  readonly tools?: readonly ModelToolSpec[];
}

export interface ModelRequestOptions {
  readonly signal?: AbortSignal;
}

export type ModelEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "reasoning_delta"; readonly text: string }
  | { readonly type: "tool_call"; readonly id: string; readonly name: string; readonly arguments: unknown }
  | { readonly type: "usage"; readonly inputTokens: number; readonly outputTokens: number }
  | { readonly type: "done" }
  | { readonly type: "error"; readonly error: Error };

export interface ModelProvider {
  readonly id: string;
  listModels(): Promise<readonly ModelInfo[]>;
  resolveModel(modelId: string): Promise<ModelInfo>;
  generate(request: ModelRequest, options?: ModelRequestOptions): AsyncIterable<ModelEvent>;
}

export const ModelProviderToken: ServiceToken<ModelProvider> = createServiceToken("model.provider");
