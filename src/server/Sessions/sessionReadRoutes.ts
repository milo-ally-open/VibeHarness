import type { ServerResponse } from "node:http";
import {
  SessionStoreToken,
  type AgentRuntime,
} from "@vibeharness/sdk";
import {
  exportSessionMarkdown,
  isSessionModeContextNote,
  listPersistentSessionSummaries,
  listWorkspaceCheckpoints,
  readChildContexts,
  readCompactionHistory,
  readPartialResponse,
  readPersistentSessionMetadataBundle,
  readPersistentSessionTitle,
  readQueuedPrompts,
  readTurnHistory,
  recoverInterruptedTurns,
  restoreWorkspaceCheckpoint,
  searchPersistentSessions,
  summarizePersistentSessionUsage,
  SessionDirectoryToken,
  clearPartialResponse,
} from "@vibeharness/agent";
import { sendJson } from "../Http/module.js";
import type { ActiveRuns } from "../Runtime/module.js";

export async function handleSessionReadRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly response: ServerResponse;
  readonly runtime: AgentRuntime;
  readonly workspaceRoot: string;
  readonly activeRuns: ActiveRuns;
  readonly mutatingSessions: Set<string>;
  readonly broadcast: (event: string, value: unknown) => void;
}): Promise<boolean> {
  const {
    method,
    pathname,
    searchParams,
    response,
    runtime,
    workspaceRoot,
    activeRuns,
    mutatingSessions,
    broadcast,
  } = input;
  if (pathname !== "/api/sessions" && !pathname.startsWith("/api/sessions/")) {
    return false;
  }

  const sessionsDirectory = runtime.get(SessionDirectoryToken);
  const sessionStore = runtime.get(SessionStoreToken);

  if (method === "GET" && pathname === "/api/sessions") {
    const requestedLimit = Number(searchParams.get("limit") ?? 500);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(1000, Math.trunc(requestedLimit)))
      : 500;
    const sessionsWithTitles = await listPersistentSessionSummaries(sessionsDirectory, { limit });
    sendJson(response, 200, { sessions: sessionsWithTitles });
    return true;
  }

  const subagentHistoryMatch = /^\/api\/sessions\/([^/]+)\/subagents$/.exec(pathname);
  if (method === "GET" && subagentHistoryMatch) {
    const parentSessionId = decodeURIComponent(subagentHistoryMatch[1]!);
    if (!await sessionStore.get(parentSessionId)) {
      sendJson(response, 404, { error: "Parent session not found." });
      return true;
    }
    const contexts = await readChildContexts(sessionsDirectory);
    const runs = contexts
      .filter((child) => child.parentSessionId === parentSessionId)
      .flatMap((child) => {
        const latest = child.runs.at(-1);
        return [{
          parentSessionId,
          parentCallId: child.parentCallId,
          childSessionId: child.sessionId,
          runId: latest?.runId ?? "",
          role: child.roleName,
          task: latest?.task ?? child.task,
          status: latest?.status ?? "interrupted",
          background: latest?.background ?? false,
          startedAt: latest?.startedAt ?? child.createdAt,
          output: latest?.summary ?? "",
          toolCalls: latest?.toolCalls ?? 0,
          ...(latest?.durationMs === undefined ? {} : { durationMs: latest.durationMs }),
          ...(latest?.error === undefined ? {} : { error: latest.error }),
          ...(latest?.usage === undefined ? {} : { usage: latest.usage }),
          ...(latest?.childResult === undefined
            ? {}
            : { childResult: latest.childResult }),
        }];
      })
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
    sendJson(response, 200, { runs });
    return true;
  }

  if (method === "GET" && pathname === "/api/sessions/search") {
    const query = searchParams.get("q") ?? "";
    if (!query.trim() || query.length > 200) {
      sendJson(response, 400, {
        error: "Search query must contain 1 to 200 characters.",
      });
      return true;
    }
    const requestedLimit = Number(searchParams.get("limit") ?? 20);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(50, Math.trunc(requestedLimit)))
      : 20;
    const hits = await searchPersistentSessions(sessionsDirectory, query, { limit });
    sendJson(response, 200, { hits });
    return true;
  }

  const exportMatch = /^\/api\/sessions\/([^/]+)\/export$/.exec(pathname);
  if (method === "GET" && exportMatch) {
    const sessionId = decodeURIComponent(exportMatch[1]!);
    const session = await sessionStore.get(sessionId);
    if (!session) {
      sendJson(response, 404, { error: "Session not found." });
      return true;
    }
    const title = await readPersistentSessionTitle(sessionsDirectory, sessionId);
    const fallbackTitle = session.messages.find((message) => message.role === "user")?.content;
    const filename = `${title ?? fallbackTitle?.slice(0, 60) ?? "conversation"}.md`;
    sendJson(response, 200, {
      filename,
      content: exportSessionMarkdown(session, title),
    });
    return true;
  }

  const checkpointMatch = /^\/api\/sessions\/([^/]+)\/checkpoints(?:\/([^/]+)\/restore)?$/
    .exec(pathname);
  if (checkpointMatch) {
    const sessionId = decodeURIComponent(checkpointMatch[1]!);
    if (!await sessionStore.get(sessionId)) {
      sendJson(response, 404, { error: "Session not found." });
      return true;
    }
    const checkpointId = checkpointMatch[2]
      ? decodeURIComponent(checkpointMatch[2])
      : undefined;
    if (method === "GET" && checkpointId === undefined) {
      const checkpoints = await listWorkspaceCheckpoints(sessionsDirectory, sessionId);
      sendJson(response, 200, { checkpoints });
      return true;
    }
    if (method === "POST" && checkpointId !== undefined) {
      if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
        sendJson(response, 409, {
          error: "Stop the active run before restoring a checkpoint.",
        });
        return true;
      }
      mutatingSessions.add(sessionId);
      try {
        const checkpoint = await restoreWorkspaceCheckpoint({
          sessionsDirectory,
          sessionId,
          checkpointId,
          workspaceRoot,
        });
        broadcast("checkpoint-restored", { sessionId, checkpointId });
        sendJson(response, 200, { checkpoint });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(response, message === "The requested checkpoint does not exist." ? 404 : 409, {
          error: message,
        });
      } finally {
        mutatingSessions.delete(sessionId);
      }
      return true;
    }
  }

  const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
  if (method === "GET" && sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]!);
    let session = await sessionStore.get(sessionId);
    if (!session) {
      sendJson(response, 404, { error: "Session not found." });
      return true;
    }
    const turns = activeRuns.has(sessionId)
      ? await readTurnHistory(sessionsDirectory, sessionId)
      : await recoverInterruptedTurns(sessionsDirectory, sessionId);
    if (!activeRuns.has(sessionId)) {
      const partial = await readPartialResponse(sessionsDirectory, sessionId);
      if (partial) {
        const partialTurn = turns.find((turn) => turn.runId === partial.runId);
        if (partialTurn?.status && partialTurn.status !== "completed") {
          let lastUserIndex = -1;
          for (const [index, message] of session.messages.entries()) {
            if (message.role === "user") lastUserIndex = index;
          }
          const alreadyPersisted = session.messages
            .slice(lastUserIndex + 1)
            .some((message) => message.role === "assistant" && message.content === partial.content);
          if (partial.content.trim() && !alreadyPersisted) {
            await sessionStore.append(sessionId, {
              role: "assistant",
              content: partial.content,
            });
            session = await sessionStore.get(sessionId) ?? session;
          }
          await clearPartialResponse(sessionsDirectory, sessionId).catch(() => undefined);
        } else if (partialTurn?.status || !partialTurn) {
          await clearPartialResponse(sessionsDirectory, sessionId).catch(() => undefined);
        }
      }
    }
    const [compactions, queuedPrompts, metadata] = await Promise.all([
      readCompactionHistory(sessionsDirectory, sessionId),
      readQueuedPrompts(sessionsDirectory, sessionId),
      readPersistentSessionMetadataBundle(sessionsDirectory, sessionId),
    ]);
    const usage = await summarizePersistentSessionUsage(
      sessionsDirectory,
      sessionId,
      {
        messages: session.messages,
        ...(metadata.model === undefined ? {} : { selectedModel: metadata.model }),
      },
    );
    const filteredMessages = session.messages.filter((message) => !isSessionModeContextNote(message));
    const requestedTail = Number(searchParams.get("tail") ?? 0);
    const tailCount = Number.isFinite(requestedTail) && requestedTail > 0
      ? Math.trunc(requestedTail)
      : 0;
    const visibleMessages = tailCount > 0 && filteredMessages.length > tailCount
      ? filteredMessages.slice(-tailCount)
      : filteredMessages;
    sendJson(response, 200, {
      session: {
        ...session,
        messages: visibleMessages,
        totalMessageCount: filteredMessages.length,
        hasMoreBefore: tailCount > 0 && filteredMessages.length > tailCount,
        title: metadata.title,
        model: metadata.model,
        mode: metadata.mode,
        goal: metadata.goal,
        traceId: metadata.traceId,
        turns,
        compactions,
        queuedPrompts,
        usage,
      },
    });
    return true;
  }

  return false;
}
