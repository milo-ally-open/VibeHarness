import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStoreToken, type AgentRuntime } from "@vibeharness/sdk";
import { readPersistentSessionGoal, SessionDirectoryToken, writePersistentSessionGoal } from "@vibeharness/agent";
import { ActiveRuns } from "../Runtime/module.js";
import { handleSessionMutationRoutes } from "./sessionMutationRoutes.js";

test("goal controls work during a run and cancel the old execution", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibe-goal-actions-"));
  const activeRuns = new ActiveRuns();
  const controller = new AbortController();
  const store = {
    get: async () => ({ id: "session", messages: [] }),
    getOrCreate: async () => ({ id: "session", messages: [] }),
    append: async () => {},
  };
  const runtime = { get: (token: unknown) => token === SessionDirectoryToken ? directory
    : token === SessionStoreToken ? store : undefined } as unknown as AgentRuntime;
  const server = createServer((request, response) => {
    void handleSessionMutationRoutes({ method: request.method, pathname: "/api/sessions/session/goal",
      request, response, runtime, activeRuns, mutatingSessions: new Set() });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  const action = async (body: object) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/goal`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return await response.json();
  };
  try {
    await writePersistentSessionGoal(directory, "session", {
      objective: "Original", status: "active", updatedAt: new Date().toISOString(),
    });
    activeRuns.register("session", controller);
    expect(await action({ action: "pause" })).toMatchObject({ goal: { status: "paused" } });
    expect(controller.signal.aborted).toBe(true);
    const editingRun = new AbortController();
    activeRuns.finish("session", controller);
    activeRuns.register("session", editingRun);
    expect(await action({ action: "edit", objective: "Edited" })).toMatchObject({
      goal: { objective: "Edited", status: "paused" },
    });
    expect(editingRun.signal.aborted).toBe(true);
    activeRuns.finish("session", editingRun);
    const clearingRun = new AbortController();
    activeRuns.register("session", clearingRun);
    expect(await action({ action: "clear" })).toEqual({});
    expect(clearingRun.signal.aborted).toBe(true);
    expect(await readPersistentSessionGoal(directory, "session")).toBeUndefined();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
