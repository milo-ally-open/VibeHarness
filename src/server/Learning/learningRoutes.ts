import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import {
  LearningServiceToken,
  SessionDirectoryToken,
  appendPersistentSessionUsage,
  listPersistentSessionSummaries,
  readPersistentSessionModel,
} from "@vibeharness/agent";
import {
  ModelProviderToken,
  SessionStoreToken,
  type AgentRuntime,
} from "@vibeharness/sdk";
import { readJson, sendJson } from "../Http/module.js";

const skillActions = ["delete", "reactivate", "rollback"] as const;
const skillScopes = ["user", "project"] as const;

export async function handleLearningRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly runtime: AgentRuntime;
  readonly settingsPath: string;
  readonly onSkillsChanged?: () => void;
}): Promise<boolean> {
  const { request, response, pathname, runtime, settingsPath } = input;
  const learning = runtime.get(LearningServiceToken);

  if (request.method === "GET" && pathname === "/api/learning") {
    sendJson(response, 200, { enabled: learning.isEnabled() });
    return true;
  }

  if (request.method === "PUT" && pathname === "/api/learning") {
    const body = await readJson(request);
    if (typeof body.enabled !== "boolean") {
      sendJson(response, 400, { error: "enabled must be a boolean." });
      return true;
    }
    await mkdir(dirname(settingsPath), { recursive: true });
    const temporaryPath = `${settingsPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify({ enabled: body.enabled }, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, settingsPath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
    learning.setEnabled(body.enabled);
    sendJson(response, 200, { enabled: body.enabled });
    return true;
  }

  if (request.method === "GET" && pathname === "/api/learning/items") {
    sendJson(response, 200, await learning.snapshot());
    return true;
  }

  if (request.method === "POST" && pathname === "/api/learning/consolidate") {
    const body = await readJson(request);
    if (body.scope !== undefined && body.scope !== "user" && body.scope !== "project") {
      sendJson(response, 400, { error: "scope must be user or project." });
      return true;
    }
    const scope = (body.scope === "user" ? "user" : "project") as "user" | "project";
    const focus = typeof body.focus === "string" && body.focus.trim()
      ? body.focus.trim().slice(0, 2_000)
      : undefined;
    const store = runtime.get(SessionStoreToken);
    const directory = runtime.get(SessionDirectoryToken);
    const requestedSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    let session = requestedSessionId ? await store.get(requestedSessionId) : undefined;
    if (requestedSessionId && !session) {
      sendJson(response, 404, { error: "Session not found." });
      return true;
    }
    if (!session) {
      const summaries = await listPersistentSessionSummaries(directory, { limit: 20 });
      const ordered = [
        ...summaries.filter((summary) => !summary.id.startsWith("subagent-")),
        ...summaries.filter((summary) => summary.id.startsWith("subagent-")),
      ];
      for (const summary of ordered) {
        const candidate = await store.get(summary.id);
        if (candidate?.messages.some((message) => message.role === "user" || message.role === "assistant")) {
          session = candidate;
          break;
        }
      }
      if (!session) {
        sendJson(response, 200, {
          applied: [],
          rejected: [],
          scope,
          reason: "no_session",
        });
        return true;
      }
    }
    const provider = runtime.get(ModelProviderToken);
    const model = await readPersistentSessionModel(directory, session.id);
    const usageRunId = randomUUID();
    const result = await learning.consolidate({
      sessionId: session.id,
      messages: session.messages,
      ...(model ? { model } : {}),
      scope,
      ...(focus ? { focus } : {}),
      onUsage: async (usage) => {
        await appendPersistentSessionUsage(directory, session.id, {
          ...usage,
          source: "learning",
          runId: usageRunId,
          roundId: "manual-consolidation",
          providerId: provider.id,
          model: model ?? "default",
        });
      },
    });
    if ((result?.applied?.length ?? 0) > 0) input.onSkillsChanged?.();
    sendJson(response, 200, {
      applied: result?.applied ?? [],
      rejected: result?.rejected ?? [],
      scope,
      sessionId: session.id,
      ...(result?.reason ? { reason: result.reason } : {}),
    });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/learning/skill") {
    const body = await readJson(request);
    if (!(skillActions as readonly unknown[]).includes(body.action)
      || !(skillScopes as readonly unknown[]).includes(body.scope)
      || typeof body.name !== "string"
      || !body.name.trim()) {
      sendJson(response, 400, { error: "A valid action, scope, and skill name are required." });
      return true;
    }
    const ok = await learning.manageSkill(
      body.action as "delete" | "reactivate" | "rollback",
      body.scope as "user" | "project",
      body.name,
    );
    if (ok) input.onSkillsChanged?.();
    sendJson(response, 200, { ok });
    return true;
  }

  if (request.method === "DELETE" && pathname === "/api/learning/items") {
    const cleared = await learning.clear();
    input.onSkillsChanged?.();
    sendJson(response, 200, cleared);
    return true;
  }

  return false;
}
