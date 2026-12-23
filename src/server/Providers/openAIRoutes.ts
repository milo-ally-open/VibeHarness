import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatGPTPlanModelProvider } from "@vibeharness/agent";
import { handleBuiltInProviderRoutes } from "./builtInProviderRoutes.js";

type OpenAIProviderRoutes = Pick<
  ChatGPTPlanModelProvider,
  "clearApiKey" | "getProfile" | "listModels" | "setApiKey" | "signIn" | "signOut" | "updateReasoningSettings"
>;

export async function handleOpenAIRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly provider: OpenAIProviderRoutes;
}): Promise<boolean> {
  return handleBuiltInProviderRoutes({
    vendor: "openai",
    label: "OpenAI",
    ...input,
    requireReasoningSummary: true,
    preserveNullProfile: true,
  });
}
