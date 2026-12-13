import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatGPTPlanModelProvider } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";

type OpenAIProviderRoutes = Pick<
  ChatGPTPlanModelProvider,
  "getProfile" | "listModels" | "signIn" | "signOut" | "updateReasoningSettings"
>;

export async function handleOpenAIRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly provider: OpenAIProviderRoutes;
}): Promise<boolean> {
  const { request, response, pathname, provider } = input;

  if (request.method === "GET" && pathname === "/api/openai/profile") {
    sendJson(response, 200, { profile: await provider.getProfile() });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/openai/reasoning") {
    const body = await readJson(request);
    const summaries = ["none", "auto", "concise", "detailed"] as const;
    if (typeof body.reasoningEffort !== "string"
      || body.reasoningEffort.length > 50
      || typeof body.reasoningSummary !== "string"
      || !summaries.includes(body.reasoningSummary as typeof summaries[number])) {
      sendJson(response, 400, {
        error: "A reasoning effort and supported summary level are required.",
      });
      return true;
    }
    const profile = await provider.updateReasoningSettings({
      reasoningEffort: body.reasoningEffort,
      reasoningSummary: body.reasoningSummary as typeof summaries[number],
    });
    sendJson(response, 200, { profile });
    return true;
  }

  if (request.method === "GET" && pathname === "/api/openai/models") {
    const models = await provider.listModels();
    sendJson(response, 200, {
      models: models.map((model) => ({
        ...model,
        id: `openai/${model.id}`,
        provider: "openai",
      })),
    });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/openai/sign-in") {
    sendJson(response, 200, { profile: await provider.signIn() });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/openai/sign-out") {
    await provider.signOut();
    sendJson(response, 200, { signedOut: true });
    return true;
  }

  return false;
}
