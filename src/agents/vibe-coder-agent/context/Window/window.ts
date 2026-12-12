import {
  CompactionPolicyToken,
  CompactionUnavailableError,
  ModelProviderToken,
  ProviderPolicyToken,
  createContextWindow,
  definePlugin,
  type CompactionPolicy,
  type CompactionRequest,
  type ConversationMessage,
  type ModelRequest,
} from "@vibeharness/sdk";
import { z } from "zod";

const configSchema = z.object({
  maxContextTokens: z.number().int().min(1_024).default(96_000),
  thresholdRatio: z.number().min(0.1).max(0.95).default(0.8),
  keepRecentMessages: z.number().int().min(1).max(80).default(12),
});
type CompactionConfig = z.infer<typeof configSchema>;

const compactionInstructions = `Create a concise handoff summary of the earlier conversation for the same coding agent.
Preserve the user's goal, decisions, constraints, files and code facts, errors and fixes,
completed work, and pending work. Do not invent facts. Return only the summary.`;

function roughTokenCount(input: CompactionRequest): number {
  const content = JSON.stringify({
    instructions: input.instructions,
    tools: input.tools,
    messages: input.messages,
  });
  const eastAsianCharacterPattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  const nonAsciiWordCharacters = content.match(eastAsianCharacterPattern)?.length ?? 0;
  const otherCharacters = content.length - nonAsciiWordCharacters;
  return Math.ceil(nonAsciiWordCharacters * 1.5 + otherCharacters / 3);
}

function recentBoundary(messages: readonly ConversationMessage[], count: number): number {
  let boundary = Math.max(0, messages.length - count);
  if (boundary === 0 && messages.length > 0) {
    boundary = messages.length === 1 ? 1 : messages.length - 1;
  }
  while (boundary > 0 && messages[boundary]?.role === "tool") boundary -= 1;
  if (boundary > 0 && messages[boundary - 1]?.toolCalls?.length) boundary -= 1;
  return boundary;
}

function toSummaryInput(messages: readonly ConversationMessage[]): string {
  return messages.map((message) => {
    const toolCalls = message.toolCalls
      ?.map((call) => `${call.name}(${JSON.stringify(call.arguments)})`)
      .join("\n");
    return [
      `[${message.role}${message.name ? `:${message.name}` : ""}]`,
      message.content,
      toolCalls ? `Tool calls:\n${toolCalls}` : "",
    ].filter(Boolean).join("\n");
  }).join("\n\n");
}

async function summarize(
  input: CompactionRequest,
  olderMessages: readonly ConversationMessage[],
): Promise<string> {
  const provider = input.provider;
  if (!provider) throw new Error("Compaction needs the runtime model provider.");

  const request: ModelRequest = {
    ...(input.model === undefined ? {} : { model: input.model }),
    instructions: compactionInstructions,
    messages: [{ role: "user", content: toSummaryInput(olderMessages) }],
  };
  let text = "";
  let completed = false;
  const options = input.signal === undefined ? {} : { signal: input.signal };
  for await (const event of provider.generate(request, options)) {
    if (event.type === "text_delta") text += event.text;
    else if (event.type === "error") throw event.error;
    else if (event.type === "done") completed = true;
  }
  if (!completed || !text.trim()) throw new Error("The model returned an empty context summary.");
  return text.trim();
}

async function compact(
  input: CompactionRequest,
  config: CompactionConfig,
): Promise<readonly ConversationMessage[]> {
  if (input.signal?.aborted) throw input.signal.reason ?? new DOMException("Compaction cancelled.", "AbortError");
  const provider = input.provider;
  if (!provider) throw new Error("Compaction needs the runtime model provider.");

  const request: ModelRequest = {
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
    messages: input.messages,
    ...(input.tools === undefined ? {} : { tools: input.tools }),
  };
  if (provider.compact) {
    try {
      const options = input.signal === undefined ? {} : { signal: input.signal };
      const result = await provider.compact(request, options);
      if (result.messages.length > 0) return result.messages;
    } catch (error) {
      if (!(error instanceof CompactionUnavailableError)) throw error;
    }
  }

  const boundary = recentBoundary(input.messages, config.keepRecentMessages);
  if (boundary === 0) return input.messages;
  const olderMessages = input.messages.slice(0, boundary);
  const recentMessages = input.messages.slice(boundary);
  const summary = await summarize(input, olderMessages);
  return [
    { role: "user", content: `Earlier conversation summary:\n${summary}` },
    ...recentMessages,
  ];
}

export const contextWindow = createContextWindow({
  name: "@vibeharness/agent.context-window",
  version: "0.1.0",
});

export const compactionPolicy = definePlugin<CompactionConfig>({
  name: "@vibeharness/agent.compaction-policy",
  version: "0.1.0",
  configSchema,
  inject: [ModelProviderToken],
  provides: [CompactionPolicyToken, ProviderPolicyToken],
}, (context) => {
  const policy: CompactionPolicy = {
    async shouldCompact(input) {
      const provider = input.provider ?? context.get(ModelProviderToken);
      let contextWindow = context.config.maxContextTokens;
      try {
        if (input.model) {
          contextWindow = (await provider.resolveModel(input.model)).contextWindow ?? contextWindow;
        }
      } catch {
        // Model aliases may not expose window metadata; use the configured safe estimate.
      }
      return roughTokenCount(input) >= contextWindow * context.config.thresholdRatio;
    },
    compact(input) {
      return compact(input, context.config);
    },
  };
  context.provide(CompactionPolicyToken, policy);
  context.provide(ProviderPolicyToken, {
    retry: { attempts: 3, delaysMs: [250, 1_000] },
    overflow: "compact",
  });
});
