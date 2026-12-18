import type { ConversationMessage } from "@vibeharness/sdk";
import {
  estimateConversationTokens,
  estimateJsonTokens,
  estimateTextTokens,
} from "../Window/tokenBudget.js";
import type { ContextTokenBreakdown } from "./sessions.js";

export function estimateRequestBreakdown(input: {
  readonly systemPrompt?: string;
  readonly instructions: string;
  readonly workspaceInstructions: string;
  readonly tools: readonly unknown[];
  readonly messages: readonly ConversationMessage[];
}): { readonly breakdown: ContextTokenBreakdown; readonly skillCount: number } {
  const skills = [...input.workspaceInstructions.matchAll(
    /<!-- source: skills index \((\d+)\) -->\r?\n([\s\S]*?)(?=\r?\n<!-- source:|$)/g,
  )];
  const totalInstructionTokens = estimateTextTokens(input.instructions);
  const skillTokens = Math.min(
    totalInstructionTokens,
    skills.reduce((sum, match) => sum + estimateTextTokens(match[2] ?? ""), 0),
  );
  const system = Math.min(
    estimateTextTokens(input.systemPrompt ?? ""),
    Math.max(0, totalInstructionTokens - skillTokens),
  );
  const other = Math.max(0, totalInstructionTokens - skillTokens - system);
  return {
    breakdown: {
      system,
      tools: estimateJsonTokens(input.tools),
      skills: skillTokens,
      messages: estimateConversationTokens(input.messages),
      other,
    },
    skillCount: skills.reduce((sum, match) => sum + Number(match[1] ?? 0), 0),
  };
}

export function scaleContextBreakdown(
  breakdown: ContextTokenBreakdown,
  totalTokens: number,
): ContextTokenBreakdown {
  const keys = ["system", "tools", "skills", "messages", "other"] as const;
  const estimateTotal = keys.reduce((sum, key) => sum + breakdown[key], 0);
  if (estimateTotal <= 0 || totalTokens <= 0) {
    return { system: 0, tools: 0, skills: 0, messages: 0, other: 0 };
  }
  const scaled = Object.fromEntries(keys.map((key) => [
    key,
    Math.round((breakdown[key] / estimateTotal) * totalTokens),
  ])) as Record<(typeof keys)[number], number>;
  const difference = totalTokens - keys.reduce((sum, key) => sum + scaled[key], 0);
  const largest = keys.reduce((previous, key) =>
    scaled[key] > scaled[previous] ? key : previous);
  scaled[largest] = Math.max(0, scaled[largest] + difference);
  return scaled;
}
