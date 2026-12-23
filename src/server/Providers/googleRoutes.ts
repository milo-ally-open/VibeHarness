import type { IncomingMessage, ServerResponse } from "node:http";
import type { GoogleModelProvider } from "@vibeharness/agent";
import { handleBuiltInProviderRoutes } from "./builtInProviderRoutes.js";

type GoogleRoutesProvider = Pick<
  GoogleModelProvider,
  "clearApiKey" | "getProfile" | "listModels" | "setApiKey" | "signIn" | "signOut" | "updateReasoningSettings"
>;

export async function handleGoogleRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly provider: GoogleRoutesProvider;
}): Promise<boolean> {
  return handleBuiltInProviderRoutes({
    vendor: "google",
    label: "Google Gemini",
    ...input,
  });
}
