import { expect, test } from "bun:test";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatGPTPlanModelProvider } from "@vibeharness/agent";
import { handleOpenAIRoutes } from "./openAIRoutes.js";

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

test("OpenAI reasoning route persists supported settings through its provider", async () => {
  let received: { reasoningEffort: string; reasoningSummary: string } | undefined;
  const provider = {
    async updateReasoningSettings(settings: {
      reasoningEffort: string;
      reasoningSummary: "none" | "auto" | "concise" | "detailed";
    }) {
      received = settings;
      return {
        subject: "account",
        clientId: "client",
        scopes: [],
        planUsageEnabled: true,
        ...settings,
      };
    },
  } as unknown as ChatGPTPlanModelProvider;
  const request = Readable.from([JSON.stringify({
    reasoningEffort: "high",
    reasoningSummary: "concise",
  })]) as IncomingMessage;
  Object.assign(request, { method: "POST" });
  const response = createResponse();

  expect(await handleOpenAIRoutes({
    request,
    response: response as unknown as ServerResponse,
    pathname: "/api/openai/reasoning",
    provider,
  })).toBe(true);
  expect(response.status).toBe(200);
  expect(received).toEqual({ reasoningEffort: "high", reasoningSummary: "concise" });
  expect(JSON.parse(response.body)).toMatchObject({
    profile: { reasoningEffort: "high", reasoningSummary: "concise" },
  });
});

test("OpenAI reasoning route rejects invalid summary levels", async () => {
  const provider = {
    async updateReasoningSettings() {
      throw new Error("Invalid settings must not reach the provider.");
    },
  } as unknown as ChatGPTPlanModelProvider;
  const request = Readable.from([JSON.stringify({
    reasoningEffort: "high",
    reasoningSummary: "verbose",
  })]) as IncomingMessage;
  Object.assign(request, { method: "POST" });
  const response = createResponse();

  await handleOpenAIRoutes({
    request,
    response: response as unknown as ServerResponse,
    pathname: "/api/openai/reasoning",
    provider,
  });

  expect(response.status).toBe(400);
  expect(JSON.parse(response.body)).toHaveProperty("error");
});
