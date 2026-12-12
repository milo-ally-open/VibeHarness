import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
    const listedCreatedSession = await fetch(`${baseUrl}/api/sessions`);
    expect(listedCreatedSession.status).toBe(200);
    expect(await listedCreatedSession.json()).toMatchObject({
      sessions: [expect.objectContaining({ id: session.id })],
    });
    const steerWithoutActiveRun = await fetch(
      `${baseUrl}/api/sessions/${session.id}/steer`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Add a follow-up." }),
      },
    );
    expect(steerWithoutActiveRun.status).toBe(409);
    const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT!);
    const workspaceIdentity = process.platform === "win32"
      ? workspace.toLocaleLowerCase()
      : workspace;
    const workspaceKey = createHash("sha256")
      .update(workspaceIdentity)
      .digest("hex")
      .slice(0, 24);
    const sessionDirectory = join(
      process.env.XDG_DATA_HOME!,
      "VibeHarness",
      "workspaces",
      workspaceKey,
      "sessions",
    );
    const sessionFile = `${createHash("sha256").update(session.id).digest("hex")}.json`;
    await mkdir(sessionDirectory, { recursive: true });
    await writeFile(join(sessionDirectory, sessionFile), JSON.stringify({
      id: session.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [{ role: "user", content: "Please improve calculator behavior." }],
    }));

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
      expect.objectContaining({
        id: session.id,
        title: "Parser implementation",
        preview: "Please improve calculator behavior.",
      }),
    ]);
    expect(listResult.sessions[0]).not.toHaveProperty("messages");

    const search = await fetch(`${baseUrl}/api/sessions/search?q=calculator`);
    expect(search.status).toBe(200);
    const searchResult = await search.json() as {
      hits: Array<{ sessionId: string; title: string; messageIndex: number }>;
    };
    expect(searchResult.hits).toEqual([
      expect.objectContaining({
        sessionId: session.id,
        title: "Parser implementation",
        messageIndex: 0,
      }),
    ]);

    const exported = await fetch(`${baseUrl}/api/sessions/${session.id}/export`);
    expect(exported.status).toBe(200);
    const exportResult = await exported.json() as { filename: string; content: string };
    expect(exportResult.filename).toBe("Parser implementation.md");
    expect(exportResult.content).toContain("# Parser implementation");
    expect(exportResult.content).toContain("Please improve calculator behavior.");

    const branched = await fetch(`${baseUrl}/api/sessions/${session.id}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(branched.status).toBe(201);
    const branch = await branched.json() as {
      session: {
        id: string;
        messages: Array<{ role: string; content: string }>;
        title?: string;
      };
    };
    expect(branch.session.id).not.toBe(session.id);
    expect(branch.session.messages).toEqual([
      { role: "user", content: "Please improve calculator behavior." },
    ]);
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
