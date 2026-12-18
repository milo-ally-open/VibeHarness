import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createProviderId,
  discoverAnthropicMessagesModels,
  deleteProviderSettings,
  discoverOpenAIResponsesModels,
  parseConfiguredProvider,
  readProviderSettings,
  saveProviderSettings,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";

export async function handleProviderRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
}): Promise<boolean> {
  const { request, response, pathname } = input;

  if (request.method === "GET" && pathname === "/api/providers") {
    const providers = await readProviderSettings();
    sendJson(response, 200, { providers: providers.map(toSafeProvider) });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/providers/discover") {
    const body = await readJson(request);
    if (typeof body.baseUrl !== "string"
      || (body.apiKey !== undefined && typeof body.apiKey !== "string")) {
      sendJson(response, 400, { error: "baseUrl and an optional apiKey are required." });
      return true;
    }
    const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;
    const models = body.apiFormat === "anthropic-messages"
      ? await discoverAnthropicMessagesModels(body.baseUrl, apiKey)
      : await discoverOpenAIResponsesModels(body.baseUrl, apiKey);
    sendJson(response, 200, { models });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/providers") {
    const body = await readJson(request);
    const candidate = parseConfiguredProvider({
      ...body,
      id: typeof body.id === "string" ? body.id : createProviderId(),
    });
    const profile = await saveProviderSettings(candidate);
    sendJson(response, 200, { provider: toSafeProvider(profile) });
    return true;
  }

  const providerMatch = /^\/api\/providers\/([^/]+)$/.exec(pathname);
  if (request.method === "DELETE" && providerMatch) {
    const deleted = await deleteProviderSettings(decodeURIComponent(providerMatch[1]!));
    sendJson(response, deleted ? 200 : 404, { deleted });
    return true;
  }

  return false;
}

function toSafeProvider<T extends { readonly apiKey?: string | undefined }>(provider: T) {
  const { apiKey, ...safeProvider } = provider;
  return { ...safeProvider, hasApiKey: Boolean(apiKey) };
}
