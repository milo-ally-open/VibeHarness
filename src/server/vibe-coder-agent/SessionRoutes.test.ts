import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("session routes delete a chat and replace the active chat", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-session-api-"));
  temporaryDirectories.push(root);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };

    const renamed = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Parser implementation" }),
    });
    expect(renamed.status).toBe(200);
    const listed = await fetch(`${baseUrl}/api/sessions`);
    expect(listed.status).toBe(200);
    const listResult = await listed.json() as {
      sessions: Array<{ id: string; title?: string }>;
    };
    expect(listResult.sessions).toEqual([
      expect.objectContaining({ id: session.id, title: "Parser implementation" }),
    ]);

    const branched = await fetch(`${baseUrl}/api/sessions/${session.id}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(branched.status).toBe(201);
    const branch = await branched.json() as {
      session: { id: string; messages: unknown[]; title?: string };
    };
    expect(branch.session.id).not.toBe(session.id);
    expect(branch.session.messages).toEqual([]);
    expect(branch.session.title).toBe("Parser implementation（分支）");

    const deleted = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeSessionId: session.id }),
    });
    expect(deleted.status).toBe(200);
    const result = await deleted.json() as { deleted: boolean; activeSessionId: string };
    expect(result.deleted).toBe(true);
    expect(result.activeSessionId).not.toBe(session.id);

    const removedSession = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    expect(removedSession.status).toBe(404);
    const replacement = await fetch(`${baseUrl}/api/sessions/${result.activeSessionId}`);
    expect(replacement.status).toBe(200);
  } finally {
    await server.close();
  }
});
