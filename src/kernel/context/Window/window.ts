import {
  CompactionPolicyToken,
  ContextManagerToken,
  ModelProviderToken,
  definePlugin,
  ProviderPolicyToken,
  type CompactionPolicy,
  type CompactionRequest,
  type CompactionWarmupRequest,
  type ConversationMessage,
  type ContextManager,
  type ModelRequest,
  selectRecentConversationMessages,
} from "@vibeharness/sdk";
import type { ModelProvider } from "@vibeharness/model";
import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { persistToolOutput } from "../ToolOutput/toolOutput.js";
import { WorkspaceInstructionProviderToken } from "../Instructions/module.js";
import { SessionDirectoryToken } from "../Sessions/sessions.js";
import { isSessionModeContextNote, projectSessionModeContext } from "../Sessions/sessionModeContext.js";
import {
  appendCompactionEnded,
  appendCompactionStarted,
} from "../Turns/turnJournal.js";
import {
  digestMessages,
  isProviderBound,
  projectCompactedMessages,
  readCompactionSnapshot,
  writeCompactionSnapshot,
  type CompactionSnapshot,
} from "./compactionState.js";
import {
  estimateConversationTokens,
  estimateJsonTokens,
  estimateTextTokens,
  fitTextToTokenBudget,
} from "./tokenBudget.js";

const configSchema = z.object({
  maxContextTokens: z.number().int().min(1_024).default(96_000),
  thresholdRatio: z.number().min(0.1).max(0.95).default(0.8),
  warmupRatio: z.number().min(0.5).max(0.94).default(0.8),
  warmupFailureLimit: z.number().int().min(1).max(5).default(2),
  warmupCooldownMs: z.number().int().min(1_000).max(3_600_000).default(600_000),
  keepRecentMessages: z.number().int().min(1).max(80).default(12),
});
type CompactionConfig = z.infer<typeof configSchema>;

const compactionInstructions = `Create a concise handoff summary of the earlier conversation for the same coding agent.
Preserve the user's goal, decisions, constraints, files and code facts, errors and fixes,
completed work, and pending work. Do not invent facts. Return only the summary.`;
const SHRINK_KEEP_RECENT_UNITS = 2;
const SHRINK_MAX_CHARS = 1_200;
const TOOL_DIGEST_MIN_CHARS = 400;
const TOOL_DIGEST_MAX_ENTRY_CHARS = 6_000;
const TOOL_DIGEST_MAX_CHARS = 600;
const TOOL_DIGEST_OUTPUT_TOKENS = 2_048;
const MAX_SPILL_CACHE_ENTRIES = 400;
const MAX_CONTEXT_MESSAGES = 10_000;
const KEEP_TOOL_OUTPUTS = new Set(["edit", "write"]);
const MAX_SUMMARY_OUTPUT_TOKENS = 4_096;
const SUMMARY_OUTPUT_CONTEXT_RATIO = 0.05;
const SUMMARY_CONTEXT_MARGIN_TOKENS = 256;
const COMPACTION_OUTPUT_RESERVE_TOKENS = 8_192;
const COMPACTION_HEADROOM_RATIO = 0.15;
const COMPACTION_HEADROOM_MIN_TOKENS = 16_000;

/** Mode instructions are current runtime state even when a provider summarizes history. */
function preserveCurrentMode(
  messages: readonly ConversationMessage[],
  source: readonly ConversationMessage[],
): readonly ConversationMessage[] {
  const current = [...source].reverse().find(isSessionModeContextNote);
  if (!current) return messages;
  return [...messages.filter((message) => !isSessionModeContextNote(message)), current];
}

/**
 * Summary compaction is replayed as ordinary conversation messages across providers/models.
 * Strip provider-private metadata (keeping session-mode context notes) so `isProviderBound`
 * stays false and snapshots persist durably for all providers.
 */
function stripProviderMetadata(
  messages: readonly ConversationMessage[],
): readonly ConversationMessage[] {
  return messages.map((message) => {
    if (message.metadata === undefined || isSessionModeContextNote(message)) {
      return message;
    }
    const { metadata: _metadata, ...rest } = message;
    return rest;
  });
}

async function compactionReplayIdentity(
  provider: ModelProvider,
  model: string | undefined,
): Promise<string | undefined> {
  try {
    return await provider.getCompactionReplayIdentity?.(model);
  } catch {
    // Compaction itself can still be applied in memory when a provider cannot
    // describe a durable replay identity (for example after a connection reset).
    return undefined;
  }
}

function compactionTriggerTokens(contextWindow: number, ratio: number): number {
  const ratioThreshold = Math.floor(contextWindow * ratio);
  const headroom = Math.max(
    Math.floor(contextWindow * COMPACTION_HEADROOM_RATIO),
    contextWindow >= 2 * COMPACTION_HEADROOM_MIN_TOKENS
      ? COMPACTION_HEADROOM_MIN_TOKENS
      : 0,
  );
  const reserved = Math.max(COMPACTION_OUTPUT_RESERVE_TOKENS, headroom);
  const availableThreshold = contextWindow - reserved;
  return availableThreshold > 0
    ? Math.min(ratioThreshold, availableThreshold)
    : ratioThreshold;
}

type SpillCache = Map<string, { readonly digest: string; readonly path: string }>;

interface CompactionWarmup {
  readonly controller: AbortController;
  task: Promise<void>;
  state: "running" | "ready" | "failed";
  mode?: "provider" | "summary";
  snapshot?: CompactionSnapshot;
}

function estimateRequestTokens(input: CompactionRequest): number {
  return estimateTextTokens(input.instructions ?? "")
    + estimateJsonTokens(input.tools ?? [])
    + estimateConversationTokens(input.messages);
}

function isSafeBoundary(messages: readonly ConversationMessage[], index: number): boolean {
  if (index <= 0 || index >= messages.length) return false;
  if (messages[index]?.role === "tool") return false;
  if (messages[index - 1]?.toolCalls?.length) return false;
  return true;
}

function recentBoundary(messages: readonly ConversationMessage[], count: number): number {
  if (messages.length <= 1) return 0;
  const start = Math.max(1, messages.length - count);
  let backward = messages.length <= count ? messages.length - 1 : start;
  while (backward > 0 && !isSafeBoundary(messages, backward)) {
    backward -= 1;
  }
  if (backward > 0 && messages.length - backward <= count) {
    return backward;
  }
  for (let candidate = start; candidate < messages.length; candidate += 1) {
    if (isSafeBoundary(messages, candidate)) return candidate;
  }
  return backward;
}

function shrinkBoundary(messages: readonly ConversationMessage[]): number {
  const starts: number[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    starts.push(index);
    if (message?.role !== "assistant" || !message.toolCalls?.length) continue;
    while (index + 1 < messages.length && messages[index + 1]?.role === "tool") index += 1;
  }
  if (starts.length <= SHRINK_KEEP_RECENT_UNITS) return messages.length;
  return starts[starts.length - SHRINK_KEEP_RECENT_UNITS]!;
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

function excerptOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.55);
  const tail = Math.floor(maxChars * 0.35);
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n... [${omitted} chars trimmed] ...\n${text.slice(-tail)}`;
}

async function spillAndShrinkOldToolOutputs(
  input: CompactionRequest,
  workspaceRoot: string | undefined,
  spillCache: SpillCache,
): Promise<readonly ConversationMessage[]> {
  if (!workspaceRoot) return input.messages;
  const boundary = shrinkBoundary(input.messages);
  if (boundary === 0) return input.messages;

  const messages = [...input.messages];
  for (let index = 0; index < boundary; index += 1) {
    const message = messages[index];
    if (message?.role !== "tool"
      || KEEP_TOOL_OUTPUTS.has(message.name ?? "")
      || message.content.length <= SHRINK_MAX_CHARS
      || !message.toolCallId) continue;

    const digest = createHash("sha256").update(message.content).digest("hex");
    const cacheKey = `${input.session.id}:${message.toolCallId}`;
    let cached = spillCache.get(cacheKey);
    if (cached?.digest === digest) {
      try {
        if (!(await stat(resolve(workspaceRoot, cached.path))).isFile()) cached = undefined;
      } catch {
        cached = undefined;
      }
    } else {
      cached = undefined;
    }

    if (!cached) {
      const path = await persistToolOutput(workspaceRoot, message.name ?? "tool", message.content)
        .catch(() => undefined);
      if (!path) continue;
      cached = { digest, path };
      spillCache.set(cacheKey, cached);
      while (spillCache.size > MAX_SPILL_CACHE_ENTRIES) {
        const oldest = spillCache.keys().next().value as string | undefined;
        if (!oldest) break;
        spillCache.delete(oldest);
      }
    }

    const locator = ` [full output saved to ${cached.path}; read with read (offset/limit)]`;
    const contentBudget = Math.max(64, SHRINK_MAX_CHARS - locator.length);
    messages[index] = {
      ...message,
      content: `${excerptOutput(message.content, contentBudget)}${locator}`,
    };
  }
  return messages;
}

function parseToolDigests(
  text: string,
  callIds: ReadonlySet<string>,
): Map<string, string> {
  const digests = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const callId = line.slice(0, separator).trim().replace(/^#/, "");
    if (!callIds.has(callId)) continue;
    const digest = line.slice(separator + 1).trim().slice(0, TOOL_DIGEST_MAX_CHARS);
    if (digest) digests.set(callId, digest);
  }
  return digests;
}

async function summarizeOldToolOutputs(
  input: CompactionRequest,
  messages: readonly ConversationMessage[],
): Promise<readonly ConversationMessage[]> {
  const provider = input.provider;
  if (!provider) throw new Error("Compaction needs the runtime model provider.");

  const boundary = shrinkBoundary(messages);
  const outputs = messages
    .slice(0, boundary)
    .filter((message) => message.role === "tool"
      && message.toolCallId
      && (message.content.length >= TOOL_DIGEST_MIN_CHARS || message.images?.length));
  if (outputs.length === 0) return messages;

  let contextWindow = 48_000;
  let supportsVision = false;
  try {
    if (input.model) {
      const model = await provider.resolveModel(input.model);
      contextWindow = model.contextWindow ?? contextWindow;
      supportsVision = model.vision === true;
    }
  } catch {
    // Model aliases may not expose metadata; use the conservative default window.
  }

  const prompt = `Summarize each old tool output for a coding agent. Keep paths, symbols, line numbers, commands, exit codes, errors, counts, and concrete findings. If a screenshot is attached, include visible layout or state facts that matter to the task. Drop repeated log noise. Do not invent facts. Reply with one line per item as #<call-id>: <digest>, with each digest at most two short lines.`;
  const inputBudget = Math.max(2_000, Math.floor(contextWindow * 0.4));
  const usedCallIds = new Set<string>();
  const selected: Array<{
    readonly callId: string;
    readonly name: string;
    readonly content: string;
    readonly images?: ConversationMessage["images"];
  }> = [];
  let usedTokens = estimateTextTokens(prompt);
  for (const output of [...outputs].sort((left, right) => right.content.length - left.content.length)) {
    const callId = output.toolCallId!;
    const content = output.content.slice(0, TOOL_DIGEST_MAX_ENTRY_CHARS)
      || "[Image attachment from this tool result.]";
    const images = supportsVision ? output.images : undefined;
    const blockTokens = estimateTextTokens(callId)
      + estimateTextTokens(output.name ?? "tool")
      + estimateTextTokens(content)
      + (images?.length ?? 0) * 1_700;
    if (usedTokens + blockTokens > inputBudget) continue;
    selected.push({
      callId,
      name: output.name ?? "tool",
      content,
      ...(images === undefined ? {} : { images }),
    });
    usedCallIds.add(callId);
    usedTokens += blockTokens;
  }
  if (selected.length === 0) return stripOldToolImages(messages, boundary);

  const request: ModelRequest = {
    ...(input.model === undefined ? {} : { model: input.model }),
    maxOutputTokens: Math.min(TOOL_DIGEST_OUTPUT_TOKENS, Math.max(256, selected.length * 128)),
    instructions: prompt,
    messages: selected.map((output) => ({
      role: "user" as const,
      content: `#${output.callId} ${output.name}\n${output.content}`,
      ...(output.images === undefined ? {} : { images: output.images }),
    })),
  };
  let text = "";
  try {
    for await (const event of provider.generate(
      request,
      input.signal === undefined ? {} : { signal: input.signal },
    )) {
      if (event.type === "text_delta") text += event.text;
      else if (event.type === "usage") await input.onUsage?.(event);
      else if (event.type === "error") throw event.error;
    }
  } catch (error) {
    if (input.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw error;
    }
    return stripOldToolImages(messages, boundary);
  }
  if (input.signal?.aborted) {
    throw input.signal.reason ?? new DOMException("Compaction cancelled.", "AbortError");
  }

  const digests = parseToolDigests(text, usedCallIds);
  const summarizedImages = new Set(selected
    .filter((output) => output.images?.length && digests.has(output.callId))
    .map((output) => output.callId));
  return stripOldToolImages(messages, boundary, {
    digests,
    summarizedImages,
  });
}

function stripOldToolImages(
  messages: readonly ConversationMessage[],
  boundary: number,
  options: {
    readonly digests?: ReadonlyMap<string, string>;
    readonly summarizedImages?: ReadonlySet<string>;
  } = {},
): readonly ConversationMessage[] {
  return messages.map((message, index) => {
    if (index >= boundary || message.role !== "tool" || !message.toolCallId) return message;
    const digest = options.digests?.get(message.toolCallId);
    const hasImages = (message.images?.length ?? 0) > 0;
    if (!digest && !hasImages) return message;

    const { images: _images, ...withoutImages } = message;
    const content = digest ? `[summarized] ${digest}` : message.content;
    const imageNotice = hasImages && !options.summarizedImages?.has(message.toolCallId)
      ? "\n[Earlier screenshot omitted during context compaction.]"
      : "";
    return { ...withoutImages, content: `${content}${imageNotice}` };
  });
}

async function summarize(
  input: CompactionRequest,
  summaryInput: string,
  maxOutputTokens: number,
): Promise<string> {
  const provider = input.provider;
  if (!provider) throw new Error("Compaction needs the runtime model provider.");

  const request: ModelRequest = {
    ...(input.model === undefined ? {} : { model: input.model }),
    maxOutputTokens,
    instructions: compactionInstructions,
    messages: [{ role: "user", content: summaryInput }],
  };
  let text = "";
  let completed = false;
  const options = input.signal === undefined ? {} : { signal: input.signal };
  for await (const event of provider.generate(request, options)) {
    if (event.type === "text_delta") text += event.text;
    else if (event.type === "usage") await input.onUsage?.(event);
    else if (event.type === "error") throw event.error;
    else if (event.type === "done") completed = true;
  }
  if (!completed || !text.trim()) throw new Error("The model returned an empty context summary.");
  return text.trim();
}

async function summaryBudget(
  input: CompactionRequest,
  config: CompactionConfig,
): Promise<{ readonly inputTokens: number; readonly outputTokens: number }> {
  const provider = input.provider;
  if (!provider) throw new Error("Compaction needs the runtime model provider.");

  let contextWindow = config.maxContextTokens;
  let providerOutputLimit: number | undefined;
  try {
    if (input.model) {
      const model = await provider.resolveModel(input.model);
      contextWindow = model.contextWindow ?? contextWindow;
      providerOutputLimit = model.maxOutputTokens;
    }
  } catch {
    // Model aliases may not expose metadata; keep the configured conservative estimate.
  }

  const outputTokens = Math.min(
    providerOutputLimit ?? MAX_SUMMARY_OUTPUT_TOKENS,
    MAX_SUMMARY_OUTPUT_TOKENS,
    Math.max(256, Math.floor(contextWindow * SUMMARY_OUTPUT_CONTEXT_RATIO)),
  );
  const fixedTokens = estimateTextTokens(compactionInstructions)
    + SUMMARY_CONTEXT_MARGIN_TOKENS;
  return {
    outputTokens,
    inputTokens: Math.max(256, contextWindow - outputTokens - fixedTokens),
  };
}

async function compact(
  input: CompactionRequest,
  config: CompactionConfig,
  workspaceRoot: string | undefined,
  spillCache: SpillCache,
): Promise<{
  readonly messages: readonly ConversationMessage[];
  readonly mode: "provider" | "summary";
}> {
  if (input.signal?.aborted) throw input.signal.reason ?? new DOMException("Compaction cancelled.", "AbortError");
  const provider = input.provider;
  if (!provider) throw new Error("Compaction needs the runtime model provider.");

  const spilledMessages = await spillAndShrinkOldToolOutputs(
    input,
    workspaceRoot,
    spillCache,
  );
  const messages = await summarizeOldToolOutputs(input, spilledMessages);
  const request: ModelRequest = {
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
    messages,
    ...(input.tools === undefined ? {} : { tools: input.tools }),
  };
  let providerCompactionError: unknown;
  if (provider.compact) {
    try {
      const options = input.signal === undefined ? {} : { signal: input.signal };
      const result = await provider.compact(request, options);
      if (result.usage) await input.onUsage?.(result.usage);
      if (result.messages.length > 0) {
        return { messages: result.messages, mode: "provider" };
      }
    } catch (error) {
      if (input.signal?.aborted) throw input.signal.reason ?? error;
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      providerCompactionError = error;
    }
  }

  const boundary = recentBoundary(messages, config.keepRecentMessages);
  if (boundary === 0) return { messages: stripProviderMetadata(messages), mode: "summary" };
  const olderMessages = messages.slice(0, boundary);
  const recentMessages = messages.slice(boundary);
  const limits = await summaryBudget(input, config);
  const summaryInput = fitTextToTokenBudget(
    toSummaryInput(olderMessages),
    limits.inputTokens,
  );
  let summary: string;
  try {
    summary = await summarize(input, summaryInput, limits.outputTokens);
  } catch (error) {
    if (input.signal?.aborted) throw input.signal.reason ?? error;
    if (error instanceof Error && error.name === "AbortError") throw error;
    summary = [
      "[Local extractive compression. Model summarization was unavailable, so this is a budget-limited transcript excerpt.]",
      summaryInput,
    ].join("\n\n");
  }
  return {
    messages: [
      { role: "user", content: `Earlier conversation summary:\n${summary}` },
      ...stripProviderMetadata(recentMessages),
    ],
    mode: "summary",
  };
}

const contextWindowSchema = z.object({
  maxMessages: z.number().int().min(2).max(MAX_CONTEXT_MESSAGES).default(MAX_CONTEXT_MESSAGES),
});

class RecentContextMessages implements ContextManager {
  constructor(readonly maxMessages: number) {}

  prepare(context: Parameters<ContextManager["prepare"]>[0]) {
    if (context.messages.length <= this.maxMessages) return context;
    return {
      ...context,
      messages: selectRecentConversationMessages(context.messages, this.maxMessages),
    };
  }
}

export const contextWindow = definePlugin({
  name: "@vibeharness/agent.context-window",
  version: "0.1.0",
  configSchema: contextWindowSchema,
  provides: [ContextManagerToken],
}, (context) => {
  context.provide(ContextManagerToken, new RecentContextMessages(context.config.maxMessages));
});

export const compactionPolicy = definePlugin<CompactionConfig>({
  name: "@vibeharness/agent.compaction-policy",
  version: "0.1.0",
  configSchema,
  inject: [ModelProviderToken],
  optionalInject: [WorkspaceInstructionProviderToken, SessionDirectoryToken],
  provides: [CompactionPolicyToken, ProviderPolicyToken],
}, (context) => {
  const spillCache: SpillCache = new Map();
  const snapshots = new Map<string, CompactionSnapshot>();
  const warmups = new Map<string, CompactionWarmup>();
  const warmupFailures = new Map<string, number>();
  const warmupCooldowns = new Map<string, number>();
  const getSnapshotDirectory = () => context.has(SessionDirectoryToken)
    ? context.get(SessionDirectoryToken)
    : undefined;

  const readProjection = async (input: CompactionRequest) => {
    const sessionMessages = input.session.messages;
    if (sessionMessages.length === 0) return undefined;
    const provider = input.provider ?? context.get(ModelProviderToken);
    const snapshotDirectory = getSnapshotDirectory();
    const cached = snapshots.get(input.session.id);
    const persisted = snapshotDirectory
      ? await readCompactionSnapshot(snapshotDirectory, input.session.id)
      : undefined;
    if (!cached && !persisted) return undefined;
    const providerReplayIdentity = await compactionReplayIdentity(provider, input.model);
    for (const snapshot of [cached, persisted]) {
      if (!snapshot) continue;
      const projection = projectCompactedMessages(
        snapshot,
        sessionMessages,
        provider.id,
        input.model,
        providerReplayIdentity,
      );
      if (projection) {
        snapshots.set(input.session.id, snapshot);
        return preserveCurrentMode(projection, sessionMessages);
      }
    }
    return undefined;
  };

  const policy: CompactionPolicy = {
    async shouldCompact(input) {
      if (await readProjection(input)) return true;
      const provider = input.provider ?? context.get(ModelProviderToken);
      let contextWindow = context.config.maxContextTokens;
      try {
        if (input.model) {
          contextWindow = (await provider.resolveModel(input.model)).contextWindow ?? contextWindow;
        }
      } catch {
        // Model aliases may not expose window metadata; use the configured safe estimate.
      }
      const messages = input.session.messages.length > 0
        ? input.session.messages
        : input.messages;
      return estimateRequestTokens({ ...input, messages: projectSessionModeContext(messages) })
        >= compactionTriggerTokens(contextWindow, context.config.thresholdRatio);
    },
    async compact(input) {
      const projection = await readProjection(input);
      if (projection) return projection;

      const workspaceRoot = context.has(WorkspaceInstructionProviderToken)
        ? context.get(WorkspaceInstructionProviderToken).workspaceRoot
        : undefined;
      const sourceMessages = input.session.messages.length > 0
        ? input.session.messages
        : input.messages;
      const source = { ...input, messages: projectSessionModeContext(sourceMessages) };
      const provider = input.provider ?? context.get(ModelProviderToken);
      const providerReplayIdentity = await compactionReplayIdentity(provider, input.model);
      const snapshotDirectory = getSnapshotDirectory();
      const compactionId = input.compactionId ?? randomUUID();
      input.onCompaction?.({
        type: "compaction_started",
        compactionId,
        providerId: provider.id,
        ...(input.model === undefined ? {} : { model: input.model }),
      });
      if (snapshotDirectory) {
        await appendCompactionStarted(snapshotDirectory, input.session.id, {
          id: compactionId,
          providerId: provider.id,
          ...(input.model === undefined ? {} : { model: input.model }),
        }).catch(() => undefined);
      }
      try {
        const warmup = warmups.get(input.session.id);
        let warmupProjection: readonly ConversationMessage[] | undefined;
        if (warmup?.state === "running") await warmup.task;
        if (warmup?.state === "ready" && warmup.snapshot) {
          warmupProjection = projectCompactedMessages(
            warmup.snapshot,
            sourceMessages,
            provider.id,
            input.model,
            providerReplayIdentity,
          );
        }
        warmups.delete(input.session.id);

        const result = warmupProjection
          ? { messages: warmupProjection, mode: warmup?.mode ?? "summary" }
          : await compact(source, context.config, workspaceRoot, spillCache);
        const compacted = preserveCurrentMode(result.messages, sourceMessages);
        const snapshot: CompactionSnapshot = {
          sourceMessageCount: sourceMessages.length,
          sourceDigest: digestMessages(sourceMessages),
          providerId: provider.id,
          ...(input.model === undefined ? {} : { model: input.model }),
          providerBound: isProviderBound(compacted),
          ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
          messages: compacted,
          updatedAt: new Date().toISOString(),
        };
        if (sourceMessages.length > 0) {
          snapshots.set(input.session.id, snapshot);
          if (snapshotDirectory
            && (!snapshot.providerBound || snapshot.providerReplayIdentity !== undefined)) {
            await writeCompactionSnapshot(snapshotDirectory, input.session.id, snapshot)
              .catch(() => undefined);
          }
        }
        if (snapshotDirectory) {
          await appendCompactionEnded(snapshotDirectory, input.session.id, {
            id: compactionId,
            status: "completed",
            mode: result.mode,
          }).catch(() => undefined);
        }
        input.onCompaction?.({
          type: "compaction_completed",
          compactionId,
          status: "completed",
          mode: result.mode,
          providerId: provider.id,
          ...(input.model === undefined ? {} : { model: input.model }),
        });
        return compacted;
      } catch (error) {
        const status = input.signal?.aborted
          || (error instanceof Error && error.name === "AbortError")
          ? "interrupted"
          : "failed";
        const message = error instanceof Error ? error.message : String(error);
        if (snapshotDirectory) {
          await appendCompactionEnded(snapshotDirectory, input.session.id, {
            id: compactionId,
            status,
            error: message,
          }).catch(() => undefined);
        }
        input.onCompaction?.({
          type: "compaction_completed",
          compactionId,
          status,
          providerId: provider.id,
          ...(input.model === undefined ? {} : { model: input.model }),
          error: message,
        });
        throw error;
      }
    },
    async warmup(input: CompactionWarmupRequest) {
      const provider = input.provider ?? context.get(ModelProviderToken);
      const sourceMessages = input.session.messages;
      if (sourceMessages.length < 3) return;
      if ((warmupCooldowns.get(input.session.id) ?? 0) > Date.now()) return;
      let contextWindow = context.config.maxContextTokens;
      try {
        if (input.model) {
          contextWindow = (await provider.resolveModel(input.model)).contextWindow ?? contextWindow;
        }
      } catch {
        // Use the configured context estimate when model metadata is unavailable.
      }
      const usedTokens = input.usage.inputTokens
        + (input.usage.cacheReadTokens ?? 0)
        + (input.usage.cacheWriteTokens ?? 0);
      const ratio = usedTokens / contextWindow;
      const warmupThreshold = compactionTriggerTokens(
        contextWindow,
        context.config.warmupRatio,
      );
      if (usedTokens < warmupThreshold || ratio >= 0.95) return;

      const sourceDigest = digestMessages(sourceMessages);
      const existing = warmups.get(input.session.id);
      if (existing?.snapshot?.sourceDigest === sourceDigest) return;
      if (existing?.state === "running") {
        existing.controller.abort(new DOMException("Compaction warmup was replaced.", "AbortError"));
      }

      const workspaceRoot = context.has(WorkspaceInstructionProviderToken)
        ? context.get(WorkspaceInstructionProviderToken).workspaceRoot
        : undefined;
      const source = { ...input, messages: projectSessionModeContext(sourceMessages) };
      const controller = new AbortController();
      const abortWarmup = () => controller.abort(
        input.signal?.reason ?? new DOMException("Compaction warmup was cancelled.", "AbortError"),
      );
      if (input.signal?.aborted) abortWarmup();
      else input.signal?.addEventListener("abort", abortWarmup, { once: true });

      const warmup: CompactionWarmup = {
        controller,
        state: "running",
        task: Promise.resolve(),
      };
      warmup.task = (async () => {
        try {
          const result = await compact(
            { ...source, signal: controller.signal },
            context.config,
            workspaceRoot,
            spillCache,
          );
          if (controller.signal.aborted) return;
          const providerReplayIdentity = await compactionReplayIdentity(provider, input.model);
          const messages = preserveCurrentMode(result.messages, sourceMessages);
          warmup.snapshot = {
            sourceMessageCount: sourceMessages.length,
            sourceDigest,
            providerId: provider.id,
            ...(input.model === undefined ? {} : { model: input.model }),
            providerBound: isProviderBound(messages),
            ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
            messages,
            updatedAt: new Date().toISOString(),
          };
          warmup.mode = result.mode;
          warmup.state = "ready";
          const snapshotDirectory = getSnapshotDirectory();
          if (snapshotDirectory
            && sourceMessages.length > 0
            && (!warmup.snapshot.providerBound || warmup.snapshot.providerReplayIdentity !== undefined)) {
            await writeCompactionSnapshot(snapshotDirectory, input.session.id, {
              sourceMessageCount: warmup.snapshot.sourceMessageCount,
              sourceDigest: warmup.snapshot.sourceDigest,
              providerId: warmup.snapshot.providerId,
              ...(warmup.snapshot.model === undefined ? {} : { model: warmup.snapshot.model }),
              providerBound: warmup.snapshot.providerBound,
              ...(warmup.snapshot.providerReplayIdentity === undefined
                ? {}
                : { providerReplayIdentity: warmup.snapshot.providerReplayIdentity }),
              messages: warmup.snapshot.messages,
            }).catch(() => undefined);
          }
          warmupFailures.delete(input.session.id);
          warmupCooldowns.delete(input.session.id);
        } catch {
          warmup.state = "failed";
          if (!controller.signal.aborted) {
            const failures = (warmupFailures.get(input.session.id) ?? 0) + 1;
            warmupFailures.set(input.session.id, failures);
            if (failures >= context.config.warmupFailureLimit) {
              warmupCooldowns.set(
                input.session.id,
                Date.now() + context.config.warmupCooldownMs,
              );
            }
          }
        } finally {
          input.signal?.removeEventListener("abort", abortWarmup);
        }
      })();
      warmups.set(input.session.id, warmup);
    },
  };
  context.provide(CompactionPolicyToken, policy);
  context.provide(ProviderPolicyToken, {
    retry: {
      attempts: 5,
      delaysMs: [2_000, 4_000, 8_000, 16_000],
      kinds: ["timeout", "network"],
    },
    overflow: "compact",
  });
  return () => {
    for (const warmup of warmups.values()) {
      warmup.controller.abort(new DOMException("Compaction policy was disposed.", "AbortError"));
    }
    warmups.clear();
    warmupFailures.clear();
    warmupCooldowns.clear();
  };
});
