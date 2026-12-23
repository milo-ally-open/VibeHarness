import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleBuiltInProviderRoutes, type BuiltInRouteProvider } from "./builtInProviderRoutes.js";

function createResponse() {
  return {
    status: 0,
    body: "",
    writeHead(status: number) {
      this.status = status;
    },
    end(value?: string) {
      this.body = value ?? "";
    },
  };
}

function makeRequest(method: string, body?: unknown): IncomingMessage {
  const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]) as IncomingMessage;
  Object.assign(req, { method });
  return req;
}

test("builtInProviderRoutes exposes unified profile, api-key, sign-in/out, reasoning, and models endpoints", async () => {
  let apiKeySaved = "";
  let reasoningSaved = "";
  const provider: BuiltInRouteProvider = {
    async getProfile() {
      return {
        connected: Boolean(apiKeySaved),
        authMode: apiKeySaved ? "api_key" : "none",
        hasApiKey: Boolean(apiKeySaved),
        supportsOAuth: false,
        ...(reasoningSaved ? { reasoningEffort: reasoningSaved } : {}),
      };
    },
    async setApiKey(apiKey) {
      apiKeySaved = apiKey;
      return (await this.getProfile())!;
    },
    async clearApiKey() {
      apiKeySaved = "";
      return (await this.getProfile())!;
    },
    async updateReasoningSettings(settings) {
      reasoningSaved = settings.reasoningEffort;
      return (await this.getProfile())!;
    },
    async listModels() {
      return [{ id: "deepseek-flash", displayName: "DeepSeek Flash", provider: "deepseek" }];
    },
    async resolveModel(id) {
      return { id, displayName: id, provider: "deepseek" };
    },
    async *generate() {
      yield { type: "done" };
    },
  };

  // Save API key
  const resKey = createResponse();
  expect(await handleBuiltInProviderRoutes({
    vendor: "deepseek",
    label: "DeepSeek",
    request: makeRequest("POST", { apiKey: "sk-ds-123" }),
    response: resKey as unknown as ServerResponse,
    pathname: "/api/deepseek/api-key",
    provider,
  })).toBe(true);
  expect(resKey.status).toBe(200);
  expect(JSON.parse(resKey.body)).toMatchObject({ profile: { connected: true, authMode: "api_key", hasApiKey: true } });

  // OAuth unsupported on DeepSeek returns clean 400
  const resOAuth = createResponse();
  expect(await handleBuiltInProviderRoutes({
    vendor: "deepseek",
    label: "DeepSeek",
    request: makeRequest("POST"),
    response: resOAuth as unknown as ServerResponse,
    pathname: "/api/deepseek/sign-in",
    provider,
  })).toBe(true);
  expect(resOAuth.status).toBe(400);

  // Reasoning update
  const resReasoning = createResponse();
  expect(await handleBuiltInProviderRoutes({
    vendor: "deepseek",
    label: "DeepSeek",
    request: makeRequest("POST", { reasoningEffort: "low" }),
    response: resReasoning as unknown as ServerResponse,
    pathname: "/api/deepseek/reasoning",
    provider,
  })).toBe(true);
  expect(resReasoning.status).toBe(200);
  expect(JSON.parse(resReasoning.body)).toMatchObject({ profile: { reasoningEffort: "low" } });

  // Models prefixed with vendor/
  const resModels = createResponse();
  expect(await handleBuiltInProviderRoutes({
    vendor: "deepseek",
    label: "DeepSeek",
    request: makeRequest("GET"),
    response: resModels as unknown as ServerResponse,
    pathname: "/api/deepseek/models",
    provider,
  })).toBe(true);
  expect(JSON.parse(resModels.body).models[0]).toMatchObject({ id: "deepseek/deepseek-flash", provider: "deepseek" });
});
