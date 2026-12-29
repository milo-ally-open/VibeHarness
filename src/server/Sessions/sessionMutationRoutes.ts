import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CompactionPolicyToken,
  selectRecentConversationMessages,
  SessionStoreToken,
  type AgentRuntime,
  type ConversationMessage,
} from "@vibeharness/sdk";
import { ModelProviderToken } from "@vibeharness/model";
import {
  appendCompactionEnded,
  appendCompactionStarted,
  branchPersistentSession,
  deletePersistentSession,
  ensureSessionModeContext,
  isSessionModeContextNote,
  readCompactionHistory,
  readPersistentSessionModel,
  readPersistentSessionGoal,
  writePersistentSessionMode,
  writePersistentSessionGoal,
  readPersistentSessionTitle,
  readPersistentSessionTraceId,
  summarizePersistentSessionUsage,
  digestMessages,
  isProviderBound,
  readCompactionSnapshot,
  SessionDirectoryToken,
  writeCompactionSnapshot,
  writePersistentSessionModel,
  writePersistentSessionTitle,
  type CompactionMode,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import type { ActiveRuns } from "../Runtime/module.js";

const MANUAL_COMPACTION_RECENT_MESSAGES = 12;
const MANUAL_COMPACTION_EXCERPT_CHARS = 8_000;

function localCompactionExcerpt(messages: readonly ConversationMessage[]): readonly ConversationMessage[] {
  const recentLimit = Math.min(
    MANUAL_COMPACTION_RECENT_MESSAGES,
    Math.max(1, Math.ceil(messages.length / 2)),
  );
  const recent = selectRecentConversationMessages(messages, recentLimit);
  const older = messages.slice(0, Math.max(0, messages.length - recent.length));
  let remaining = MANUAL_COMPACTION_EXCERPT_CHARS;
  const excerpts: string[] = [];
  for (const message of [...older].reverse()) {
    if (remaining <= 0) break;
    const role = message.role === "tool" ? `tool:${message.name ?? "unknown"}` : message.role;
    const content = message.content.trim();
    if (!content) continue;
    const excerpt = content.slice(0, Math.min(1_200, remaining));
    excerpts.push(`${role}: ${excerpt}`);
    remaining -= excerpt.length;
  }
  excerpts.reverse();
  return [
    {
      role: "user",
      content: [
        "[Local extractive compression. This bounded excerpt preserves earlier conversation context.]",
        ...excerpts,
      ].join("\n\n"),
    },
    // Local snapshots are replayed as ordinary conversation messages. Strip
    // provider-native response/item metadata so a provider reset cannot make
    // an otherwise useful local snapshot non-durable or tied to one endpoint.
    ...recent.map(({ metadata: _providerMetadata, ...message }) => message),
  ];
}

export async function handleSessionMutationRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly runtime: AgentRuntime;
  readonly activeRuns: ActiveRuns;
  readonly mutatingSessions: Set<string>;
}): Promise<boolean> {
  const {
    method,
    pathname,
    request,
    response,
    runtime,
    activeRuns,
    mutatingSessions,
  } = input;

  if (method === "POST" && pathname === "/api/sessions") {
    const sessionId = randomUUID();
    const session = await runtime.get(SessionStoreToken).getOrCreate(sessionId);
    sendJson(response, 201, { session });
    return true;
  }

  const compactMatch = /^\/api\/sessions\/([^/]+)\/compact$/.exec(pathname);
  if (method === "POST" && compactMatch) {
    const sessionId = decodeURIComponent(compactMatch[1]!);
    const forceLocal = new URL(request.url ?? pathname, "http://127.0.0.1")
      .searchParams.get("local") === "1";
    if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
      sendJson(response, 409, { error: "Stop the active run before compacting this session." });
      return true;
    }
    if (!forceLocal && !runtime.has(CompactionPolicyToken)) {
      sendJson(response, 501, { error: "Context compaction is not available in this Agent runtime." });
      return true;
    }
    mutatingSessions.add(sessionId);
    try {
      const session = await runtime.get(SessionStoreToken).get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      if (session.messages.length < 2) {
        sendJson(response, 409, { error: "There is not enough conversation history to compact yet." });
        return true;
      }
      const body = await readJson(request) as { model?: unknown };
      const requestedModel = typeof body.model === "string" && body.model.trim()
        ? body.model.trim()
        : undefined;
      const directory = runtime.get(SessionDirectoryToken);
      const persistedModel = await readPersistentSessionModel(directory, sessionId);
      const model = requestedModel ?? persistedModel;
      const provider = !forceLocal && runtime.has(ModelProviderToken)
        ? runtime.get(ModelProviderToken)
        : undefined;
      const providerId = forceLocal ? "local" : (provider?.id ?? "local");
      const compactionId = randomUUID();
      await appendCompactionStarted(directory, sessionId, {
        id: compactionId,
        providerId,
        ...(model === undefined ? {} : { model }),
      });

      let readProviderReplayIdentity: (() => Promise<string | undefined>) | undefined;
      let messages: readonly ConversationMessage[];
      let usedLocalFallback = false;
      try {
        try {
          if (forceLocal || !provider) {
            messages = localCompactionExcerpt(session.messages);
            usedLocalFallback = true;
          } else {
            readProviderReplayIdentity = async () =>
              await provider.getCompactionReplayIdentity?.(model);
            messages = await runtime.get(CompactionPolicyToken).compact({
              session,
              messages: session.messages,
              ...(model === undefined ? {} : { model }),
              provider,
              compactionId,
            });
          }
        } catch {
          // Manual compaction must remain usable when a provider's compact API is
          // unavailable, rejects the request, or drops its connection. Preserve
          // a bounded local extract and report the degraded path to the UI.
          messages = localCompactionExcerpt(session.messages);
          usedLocalFallback = true;
        }
        let providerReplayIdentity: string | undefined;
        if (!usedLocalFallback && readProviderReplayIdentity) {
          try {
            providerReplayIdentity = await readProviderReplayIdentity();
          } catch {
            // Keep a successful in-memory compression when a provider cannot
            // identify a replay-safe durable snapshot.
          }
        }
        const providerBound = isProviderBound(messages);
        const durable = !providerBound || providerReplayIdentity !== undefined;
        if (durable) {
          await writeCompactionSnapshot(directory, sessionId, {
            sourceMessageCount: session.messages.length,
            sourceDigest: digestMessages(session.messages),
            providerId,
            ...(model === undefined ? {} : { model }),
            providerBound,
            ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
            messages,
          });
          const saved = await readCompactionSnapshot(directory, sessionId);
          if (!saved || saved.sourceDigest !== digestMessages(session.messages)) {
            throw new Error("压缩结果已生成，但没有成功保存上下文快照。");
          }
        }
        const compactionMode: CompactionMode = !usedLocalFallback && providerBound
          ? "provider"
          : "summary";
        await appendCompactionEnded(directory, sessionId, {
          id: compactionId,
          status: "completed",
          mode: compactionMode,
        });
        const [usage, compactions] = await Promise.all([
          summarizePersistentSessionUsage(directory, sessionId, {
            messages: session.messages,
            ...(model === undefined ? {} : { selectedModel: model }),
            providerId,
            ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
            ...(durable ? {} : { compactedMessages: messages }),
          }),
          readCompactionHistory(directory, sessionId),
        ]);
        sendJson(response, 200, {
          success: true,
          compactedMessages: messages.length,
          durable,
          usedLocalFallback,
          usage,
          compactions,
        });
      } catch (compactionError) {
        await appendCompactionEnded(directory, sessionId, {
          id: compactionId,
          status: "failed",
          error: compactionError instanceof Error
            ? compactionError.message
            : String(compactionError),
        }).catch(() => undefined);
        throw compactionError;
      }
    } catch (error) {
      sendJson(response, 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }

  const branchMatch = /^\/api\/sessions\/([^/]+)\/branch$/.exec(pathname);
  if (method === "POST" && branchMatch) {
    const sourceId = decodeURIComponent(branchMatch[1]!);
    if (activeRuns.has(sourceId) || mutatingSessions.has(sourceId)) {
      sendJson(response, 409, {
        error: "Stop the active run before branching this session.",
      });
      return true;
    }
    mutatingSessions.add(sourceId);
    try {
      const body = await readJson(request) as { messageCount?: unknown };
      const source = await runtime.get(SessionStoreToken).get(sourceId);
      if (!source) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      if (body.messageCount !== undefined && (!Number.isSafeInteger(body.messageCount)
        || (body.messageCount as number) < 0 || (body.messageCount as number) > source.messages.length)) {
        sendJson(response, 400, { error: "messageCount must select a point inside the session transcript." });
        return true;
      }
      const directory = runtime.get(SessionDirectoryToken);
      const session = await branchPersistentSession(directory, source, body.messageCount as number | undefined);
      sendJson(response, 201, {
        session: {
          ...session,
          title: await readPersistentSessionTitle(directory, session.id),
          model: await readPersistentSessionModel(directory, session.id),
          traceId: await readPersistentSessionTraceId(directory, session.id),
        },
      });
    } finally {
      mutatingSessions.delete(sourceId);
    }
    return true;
  }

  const modelMatch = /^\/api\/sessions\/([^/]+)\/model$/.exec(pathname);
  if (method === "PUT" && modelMatch) {
    const sessionId = decodeURIComponent(modelMatch[1]!);
    if (mutatingSessions.has(sessionId)) {
      sendJson(response, 409, { error: "This session is being changed." });
      return true;
    }
    mutatingSessions.add(sessionId);
    try {
      const session = await runtime.get(SessionStoreToken).get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      const body = await readJson(request);
      if (typeof body.model !== "string"
        || !body.model.trim()
        || body.model.trim().length > 300) {
        sendJson(response, 400, {
          error: "A model id between 1 and 300 characters is required.",
        });
        return true;
      }
      const model = body.model.trim();
      const usage = await summarizePersistentSessionUsage(
        runtime.get(SessionDirectoryToken), sessionId, { messages: session.messages, selectedModel: model },
      );
      await writePersistentSessionModel(
        runtime.get(SessionDirectoryToken),
        sessionId,
        model,
      );
      // Warm provider metadata while the user is composing. This does not
      // generate tokens or delay the model-selection response.
      void runtime.get(ModelProviderToken).resolveModel(model).catch(() => undefined);
      sendJson(response, 200, { model, usage });
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }

  const modeMatch = /^\/api\/sessions\/([^/]+)\/mode$/.exec(pathname);
  if (method === "PUT" && modeMatch) {
    const sessionId = decodeURIComponent(modeMatch[1]!);
    const body = await readJson(request);
    if (body.mode !== "default" && body.mode !== "plan" && body.mode !== "goal" && body.mode !== "learn") {
      sendJson(response, 400, { error: "Mode must be default, plan, goal, or learn." });
      return true;
    }
    if (mutatingSessions.has(sessionId) || activeRuns.has(sessionId)) {
      sendJson(response, 409, { error: "Stop the active run before changing its mode." });
      return true;
    }
    mutatingSessions.add(sessionId);
    try {
      const session = await runtime.get(SessionStoreToken).get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      await writePersistentSessionMode(runtime.get(SessionDirectoryToken), sessionId, body.mode);
      await ensureSessionModeContext(runtime.get(SessionStoreToken), sessionId, body.mode);
      sendJson(response, 200, { mode: body.mode });
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }

  const goalMatch = /^\/api\/sessions\/([^/]+)\/goal$/.exec(pathname);
  if (method === "PUT" && goalMatch) {
    const sessionId = decodeURIComponent(goalMatch[1]!);
    if (mutatingSessions.has(sessionId)) {
      sendJson(response, 409, { error: "This session is being changed." });
      return true;
    }
    mutatingSessions.add(sessionId);
    try {
      const session = await runtime.get(SessionStoreToken).get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      const body = await readJson(request) as {
        action?: unknown;
        objective?: unknown;
        stopReason?: unknown;
      };
      if (!(typeof body.action === "string" && ["set", "edit", "pause", "resume", "clear"].includes(body.action))) {
        sendJson(response, 400, { error: "Goal action must be set, edit, pause, resume, or clear." });
        return true;
      }
      const directory = runtime.get(SessionDirectoryToken);
      const current = await readPersistentSessionGoal(directory, sessionId);
      const now = new Date().toISOString();
      if (body.action === "set" || body.action === "edit") {
        if (typeof body.objective !== "string"
          || !body.objective.trim()
          || body.objective.trim().length > 4_000) {
          sendJson(response, 400, { error: "A goal between 1 and 4,000 characters is required." });
          return true;
        }
        const objective = body.objective.trim();
        const wasRunning = activeRuns.has(sessionId);
        activeRuns.abort(sessionId, "Goal changed by the user.");
        const sameObjective = current?.objective === objective;
        const nextGoal = {
          objective,
          status: wasRunning ? "paused" as const : "active" as const,
          updatedAt: now,
          ...(wasRunning ? { stopReason: "Goal edited by the user. Resume to continue." } : {}),
          ...(sameObjective && current?.evidence ? { evidence: current.evidence } : {}),
          ...(sameObjective && current?.progress ? { progress: current.progress } : {}),
        };
        await writePersistentSessionGoal(directory, sessionId, nextGoal);
        await writePersistentSessionMode(directory, sessionId, "goal");
        await ensureSessionModeContext(runtime.get(SessionStoreToken), sessionId, "goal", false, nextGoal);
      } else if (body.action === "pause" || body.action === "resume") {
        if (!current) {
          sendJson(response, 409, { error: "There is no goal to pause or resume." });
          return true;
        }
        if (body.action === "pause") activeRuns.abort(sessionId, "Goal paused by the user.");
        const next = body.action === "pause"
          ? {
            ...current,
            status: "paused" as const,
            updatedAt: now,
            stopReason: typeof body.stopReason === "string"
              ? body.stopReason.trim().slice(0, 2_000)
              : "Paused by the user.",
          }
          : (({ stopReason: _stopReason, ...rest }) => ({
            ...rest,
            status: "active" as const,
            updatedAt: now,
          }))(current);
        await writePersistentSessionGoal(directory, sessionId, next);
      } else if (body.action === "clear") {
        activeRuns.abort(sessionId, "Goal cleared by the user.");
        await writePersistentSessionGoal(directory, sessionId, undefined);
        await writePersistentSessionMode(directory, sessionId, "default");
        await ensureSessionModeContext(runtime.get(SessionStoreToken), sessionId, "default");
      } else {
        sendJson(response, 400, { error: "Goal action must be set, edit, pause, resume, or clear." });
        return true;
      }
      sendJson(response, 200, { goal: await readPersistentSessionGoal(directory, sessionId) });
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }

  const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]!);
    const body = await readJson(request);
    if (typeof body.title !== "string"
      || !body.title.trim()
      || body.title.trim().length > 100) {
      sendJson(response, 400, {
        error: "A title between 1 and 100 characters is required.",
      });
      return true;
    }
    if (mutatingSessions.has(sessionId)) {
      sendJson(response, 409, { error: "This session is being changed." });
      return true;
    }
    mutatingSessions.add(sessionId);
    try {
      const directory = runtime.get(SessionDirectoryToken);
      const session = await runtime.get(SessionStoreToken).get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      const title = body.title.trim();
      await writePersistentSessionTitle(directory, sessionId, title);
      sendJson(response, 200, { title });
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }
  if (method === "DELETE" && sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]!);
    const body = await readJson(request);
    if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
      sendJson(response, 409, {
        error: "Stop the active run before deleting this session.",
      });
      return true;
    }
    mutatingSessions.add(sessionId);
    try {
      const sessionStore = runtime.get(SessionStoreToken) as unknown as { flush?: (id?: string) => Promise<void> };
      await sessionStore.flush?.(sessionId);
      const session = await runtime.get(SessionStoreToken).get(sessionId);
      if (!session) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      const deleted = await deletePersistentSession(
        runtime.get(SessionDirectoryToken),
        sessionId,
      );
      if (!deleted) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }

      // Deleting the selected conversation must leave the session store empty
      // when it was the last one. The renderer can select an existing session
      // after refreshing, or show the empty state; creating a replacement here
      // makes deletion look like it did nothing.
      sendJson(response, 200, { deleted: true });
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }

  return false;
}
