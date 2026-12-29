import { expect, test } from "bun:test";
import { estimateRequestBreakdown, scaleContextBreakdown } from "./contextBreakdown.js";
import { estimateConversationTokens, estimateJsonTokens, estimateTextTokens } from "../Window/tokenBudget.js";

test("request context estimates split skill text from other instructions", () => {
  const instructions = "Base instructions\n\n<!-- source: skills index (2) -->\nAvailable skills\n- one\n- two\n\n<!-- source: AGENTS.md -->\nFollow the project rules.";
  const tools = [{ name: "read", description: "Read a file" }];
  const messages = [{ role: "user" as const, content: "Inspect this file" }];
  const result = estimateRequestBreakdown({
    systemPrompt: "Base instructions",
    instructions,
    workspaceInstructions: instructions,
    tools,
    messages,
  });
  expect(result.skillCount).toBe(2);
  expect(result.breakdown.skills).toBeGreaterThan(0);
  expect(result.breakdown.other).toBeGreaterThan(0);
  expect(Object.values(result.breakdown).reduce((sum, value) => sum + value, 0)).toBe(
    estimateTextTokens(instructions) + estimateJsonTokens(tools) + estimateConversationTokens(messages),
  );
});

test("usage scaling preserves integer totals", () => {
  const scaled = scaleContextBreakdown({
    system: 100,
    tools: 100,
    skills: 100,
    messages: 600,
    other: 100,
  }, 1_003);
  expect(Object.values(scaled).reduce((sum, value) => sum + value, 0)).toBe(1_003);
});

test("small reported usage is distributed without exceeding the total", () => {
  const equal = { system: 1, tools: 1, skills: 1, messages: 1, other: 1 };
  const scaled = scaleContextBreakdown(equal, 3);
  expect(Object.values(scaled).reduce((sum, value) => sum + value, 0)).toBe(3);
  expect(Object.values(scaled).every((value) => Number.isSafeInteger(value) && value >= 0)).toBe(true);
  expect(scaleContextBreakdown({ system: 0, tools: 0, skills: 0, messages: 4, other: 0 }, 7))
    .toEqual({ system: 0, tools: 0, skills: 0, messages: 7, other: 0 });
});
