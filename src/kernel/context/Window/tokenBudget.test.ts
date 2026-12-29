import { expect, test } from "bun:test";
import {
  estimateConversationTokens,
  estimateJsonTokens,
  estimateTextTokens,
  fitTextToTokenBudget,
  PromptTooLargeError,
  resolveOutputTokenBudget,
} from "./tokenBudget.js";

test("estimates CJK, prose, structured values, and provider metadata with separate densities", () => {
  expect(estimateTextTokens("你好世界")).toBe(4);
  expect(estimateTextTokens("abcdefgh")).toBe(2);
  expect(estimateJsonTokens({ path: "src/app.ts", line: 12 })).toBeGreaterThan(0);

  const tokens = estimateConversationTokens([{
    role: "assistant",
    content: "Done.",
    toolCalls: [{ id: "call-1", name: "read", arguments: { path: "src/app.ts" } }],
    metadata: { provider: { endpoint: "https://api.example.test" } },
  }]);
  expect(tokens).toBeGreaterThan(estimateTextTokens("Done."));
});

test("fits serialized history into a token budget while preserving its beginning and end", () => {
  const input = `Task requirements ${"requirement detail ".repeat(100)}Final error: E_TOOL_FAILED`;
  const fitted = fitTextToTokenBudget(input, 32);

  expect(estimateTextTokens(fitted)).toBeLessThanOrEqual(32);
  expect(fitted).toContain("Earlier context omitted");
  expect(fitted).toContain("Task requirements");
  expect(fitted).toContain("E_TOOL_FAILED");
});

test("estimates visual context without counting base64 bytes as text tokens", () => {
  const image = { mimeType: "image/png", data: "A".repeat(1_000_000) };
  const tokens = estimateConversationTokens([{
    role: "tool",
    name: "browser_screenshot",
    toolCallId: "screenshot-call",
    content: "Screenshot captured.",
    images: [image],
  }]);

  expect(tokens).toBeGreaterThan(1_700);
  expect(tokens).toBeLessThan(2_000);
});

test("clamps a declared output limit to the remaining model context", () => {
  expect(resolveOutputTokenBudget({
    configuredMaxOutputTokens: 8_192,
    contextWindow: 10_000,
    inputTokens: 5_000,
  })).toEqual({
    tokens: 3_976,
    available: 3_976,
    overflow: false,
  });
});

test("detects when a prompt cannot leave the model minimum response budget", () => {
  const budget = resolveOutputTokenBudget({
    configuredMaxOutputTokens: 8_192,
    contextWindow: 10_000,
    inputTokens: 9_000,
  });

  expect(budget?.overflow).toBe(true);
  expect(() => {
    if (budget?.overflow) {
      throw new PromptTooLargeError(9_000, budget.tokens, 10_000);
    }
  }).toThrow("leaves too little room");
});

test("does not invent an output limit when the model has not declared one", () => {
  expect(resolveOutputTokenBudget({ inputTokens: 2_000 })).toBeUndefined();
});

test("ignores internal vibeharness replay metadata when estimating conversation tokens", () => {
  const baseMessage = {
    role: "assistant" as const,
    content: "Done.",
    toolCalls: [{ id: "call-1", name: "read", arguments: { path: "src/app.ts" } }],
  };
  const baseTokens = estimateConversationTokens([baseMessage]);
  const withReplayMetadata = estimateConversationTokens([{
    ...baseMessage,
    metadata: {
      vibeharnessOpenAIResponses: {
        items: [
          { type: "reasoning", encrypted_content: "X".repeat(120_000) },
          { type: "message", content: [{ text: "Done." }] },
        ],
      },
      vibeharnessAnthropicMessages: { blocks: [{ type: "thinking", signature: "Y".repeat(40_000) }] },
      vibeharnessGeminiThoughtSignatures: { "call-1": "Z".repeat(40_000) },
    },
  }]);

  expect(withReplayMetadata).toBe(baseTokens);
});
