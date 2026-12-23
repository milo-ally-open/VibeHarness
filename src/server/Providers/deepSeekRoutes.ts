import type { IncomingMessage, ServerResponse } from "node:http";
import type { DeepSeekModelProvider } from "@vibeharness/agent";
import { handleBuiltInProviderRoutes } from "./builtInProviderRoutes.js";

type DeepSeekRoutesProvider = Pick<
  DeepSeekModelProvider,
  "clearApiKey" | "getProfile" | "listModels" | "setApiKey" | "updateReasoningSettings"
>;

export async function handleDeepSeekRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly provider: DeepSeekRoutesProvider;
}): Promise<boolean> {
  return handleBuiltInProviderRoutes({
    vendor: "deepseek",
    label: "DeepSeek",
    ...input,
  });
}
