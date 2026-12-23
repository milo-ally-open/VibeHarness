import type { IncomingMessage, ServerResponse } from "node:http";
import type { AnthropicModelProvider } from "@vibeharness/agent";
import { handleBuiltInProviderRoutes } from "./builtInProviderRoutes.js";

type AnthropicRoutesProvider = Pick<
  AnthropicModelProvider,
  "clearApiKey" | "getProfile" | "listModels" | "setApiKey" | "signIn" | "signOut" | "updateReasoningSettings"
>;

export async function handleAnthropicRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly provider: AnthropicRoutesProvider;
}): Promise<boolean> {
  return handleBuiltInProviderRoutes({
    vendor: "anthropic",
    label: "Anthropic",
    ...input,
  });
}
