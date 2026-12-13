import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SessionStoreToken, type AgentRuntime } from "@vibeharness/sdk";
import {
  branchPersistentSession,
  deletePersistentSession,
  readPersistentSessionModel,
  readPersistentSessionTitle,
  readPersistentSessionTraceId,
  SessionDirectoryToken,
  writePersistentSessionModel,
  writePersistentSessionTitle,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import type { ActiveRuns } from "../Runtime/module.js";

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
      const source = await runtime.get(SessionStoreToken).get(sourceId);
      if (!source) {
        sendJson(response, 404, { error: "Session not found." });
        return true;
      }
      const directory = runtime.get(SessionDirectoryToken);
      const session = await branchPersistentSession(directory, source);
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
      await writePersistentSessionModel(
        runtime.get(SessionDirectoryToken),
        sessionId,
        model,
      );
      sendJson(response, 200, { model });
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

      const result: { deleted: true; activeSessionId?: string } = { deleted: true };
      if (body.activeSessionId === sessionId) {
        const replacementId = randomUUID();
        await runtime.get(SessionStoreToken).getOrCreate(replacementId);
        result.activeSessionId = replacementId;
      }
      sendJson(response, 200, result);
    } finally {
      mutatingSessions.delete(sessionId);
    }
    return true;
  }

  return false;
}
