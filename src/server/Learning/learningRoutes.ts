import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import {
  LearningServiceToken,
  SessionDirectoryToken,
  appendPersistentSessionUsage,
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
    if (typeof body.sessionId !== "string" || !body.sessionId.trim()) {
      sendJson(response, 400, { error: "sessionId is required." });
      return true;
    }
    const session = await runtime.get(SessionStoreToken).get(body.sessionId);
    if (!session) {
      sendJson(response, 404, { error: "Session not found." });
      return true;
    }
    const provider = runtime.get(ModelProviderToken);
    const directory = runtime.get(SessionDirectoryToken);
    const model = await readPersistentSessionModel(directory, session.id);
    const usageRunId = randomUUID();
    const result = await learning.consolidate({
      sessionId: session.id,
      messages: session.messages,
      ...(model ? { model } : {}),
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
    sendJson(response, 200, {
      applied: result?.applied ?? [],
      rejected: result?.rejected ?? [],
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
    sendJson(response, 200, { ok });
    return true;
  }

  if (request.method === "DELETE" && pathname === "/api/learning/items") {
    sendJson(response, 200, await learning.clear());
    return true;
  }

  return false;
}
