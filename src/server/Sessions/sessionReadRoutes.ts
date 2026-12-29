import type { ServerResponse } from "node:http";
import {
  SessionStoreToken,
  type AgentRuntime,
} from "@vibeharness/sdk";
import { ModelProviderToken } from "@vibeharness/model";
import {
  exportSessionMarkdown,
  isSessionModeContextNote,
  listPersistentSessionSummaries,
  listWorkspaceCheckpoints,
  readWorkspaceCheckpointFileDiff,
  readChildContexts,
  readCompactionHistory,
  readPartialResponse,
  readPersistentSessionMetadataBundle,
  readPersistentSessionTitle,
  readQueuedPrompts,
  readSessionJournalSnapshot,
  readTurnHistory,
  recoverInterruptedTurns,
  restoreWorkspaceCheckpoint,
  searchPersistentSessions,
  summarizePersistentSessionUsage,
  SessionDirectoryToken,
  clearPartialResponse,
  type WorkspaceFolderEntry,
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
  readonly workspaceFolders?: () => readonly WorkspaceFolderEntry[];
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
    workspaceFolders,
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
      .filter((child) => child.parentSessionId === parentSessionId && child.roleId !== "sidechat")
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

  const checkpointMatch = /^\/api\/sessions\/([^/]+)\/checkpoints(?:\/([^/]+)\/(restore|diff))?$/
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
    const action = checkpointMatch[3];
    if (method === "GET" && checkpointId === undefined) {
      const checkpoints = await listWorkspaceCheckpoints(sessionsDirectory, sessionId);
      sendJson(response, 200, { checkpoints });
      return true;
    }
    if (method === "GET" && checkpointId !== undefined && action === "diff") {
      const filePath = searchParams.get("path") ?? "";
      if (!filePath) {
        sendJson(response, 400, { error: "Query parameter 'path' is required." });
        return true;
      }
      const diff = await readWorkspaceCheckpointFileDiff({
        sessionsDirectory,
        sessionId,
        checkpointId,
        path: filePath,
      });
      if (!diff) {
        sendJson(response, 404, { error: "The requested checkpoint file does not exist." });
        return true;
      }
      sendJson(response, 200, { diff });
      return true;
    }
    if (method === "POST" && checkpointId !== undefined && action === "restore") {
      if (activeRuns.has(sessionId) || mutatingSessions.has(sessionId)) {
        sendJson(response, 409, {
          error: "Stop the active run before restoring a checkpoint.",
        });
        return true;
      }
      mutatingSessions.add(sessionId);
      try {
        const folders = workspaceFolders?.();
        const allowedRoots = folders?.length ? folders.map((item) => item.path) : [workspaceRoot];
        const checkpoint = await restoreWorkspaceCheckpoint({
          sessionsDirectory,
          sessionId,
          checkpointId,
          workspaceRoot,
          allowedWorkspaceRoots: allowedRoots,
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
    const isRunning = activeRuns.has(sessionId);
    const [initialSession, journalSnapshot, partial, metadata] = await Promise.all([
      sessionStore.get(sessionId),
      readSessionJournalSnapshot(sessionsDirectory, sessionId, {
        recoverInterrupted: !isRunning,
      }),
      isRunning ? Promise.resolve(undefined) : readPartialResponse(sessionsDirectory, sessionId),
      readPersistentSessionMetadataBundle(sessionsDirectory, sessionId),
    ]);
    let session = initialSession;
    if (!session) {
      sendJson(response, 404, { error: "Session not found." });
      return true;
    }
    const { turns, compactions, queuedPrompts } = journalSnapshot;
    if (!isRunning && partial) {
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
    const provider = runtime.has(ModelProviderToken)
      ? runtime.get(ModelProviderToken)
      : undefined;
    const providerReplayIdentity = provider
      ? await Promise.resolve(provider.getCompactionReplayIdentity?.(metadata.model)).catch(() => undefined)
      : undefined;
    const usage = await summarizePersistentSessionUsage(
      sessionsDirectory,
      sessionId,
      {
        messages: session.messages,
        ...(metadata.model === undefined ? {} : { selectedModel: metadata.model }),
        ...(provider === undefined ? {} : { providerId: provider.id }),
        ...(providerReplayIdentity === undefined ? {} : { providerReplayIdentity }),
      },
    );
    const filteredMessages = session.messages.filter((message) => !isSessionModeContextNote(message));
    const requestedTail = Number(searchParams.get("tail") ?? 0);
    const tailCount = Number.isFinite(requestedTail) && requestedTail > 0
      ? Math.trunc(requestedTail)
      : 0;
    let tailStart = tailCount > 0 && filteredMessages.length > tailCount
      ? filteredMessages.length - tailCount
      : 0;
    if (tailStart > 0) {
      // Align tail windows backward to the nearest user prompt boundary so a
      // turn is not split in half with orphaned assistant/tool messages at the top.
      const minStart = Math.max(0, tailStart - 120);
      let aligned = tailStart;
      while (aligned > minStart && filteredMessages[aligned]?.role !== "user") {
        aligned -= 1;
      }
      if (filteredMessages[aligned]?.role === "user") {
        tailStart = aligned;
      }
    }
    const visibleMessages = tailStart > 0
      ? filteredMessages.slice(tailStart)
      : filteredMessages;
    sendJson(response, 200, {
      session: {
        ...session,
        messages: visibleMessages,
        totalMessageCount: filteredMessages.length,
        hasMoreBefore: tailStart > 0,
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
