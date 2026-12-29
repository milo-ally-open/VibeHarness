import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureWorkspaceMutation } from "@vibeharness/agent";
import { startServer } from "../server.js";

const roots: string[] = [];
const envKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "VIBEHARNESS_PROJECT_ROOT",
  "XDG_DATA_HOME",
] as const;
const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of envKeys) {
    const value = previousEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("session checkpoint routes list and restore write/edit snapshots", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-checkpoint-api-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const dataRoot = join(root, "data");
  const sessionsDirectory = join(
    dataRoot,
    "VibeHarness",
    "workspaces",
    sessionWorkspaceKey(workspaceRoot),
    "sessions",
  );
  await mkdir(workspaceRoot);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspaceRoot;
  // Keep external package imports resolvable from the real application node_modules.
  process.env.VIBEHARNESS_PROJECT_ROOT = process.cwd();
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = dataRoot;

  const server = await startServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: "POST" });
    const { session } = await created.json() as { session: { id: string } };
    const file = join(workspaceRoot, "restore.txt");
    await writeFile(file, "original", "utf8");
    await captureWorkspaceMutation({
      sessionsDirectory,
      sessionId: session.id,
      runId: "checkpoint-run",
      workspaceRoot,
      path: "restore.txt",
      mutate: () => writeFile(file, "modified", "utf8"),
    });

    const listed = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/checkpoints`,
    );
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      checkpoints: [{ id: "checkpoint-run", status: "complete" }],
    });

    const diffed = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/checkpoints/checkpoint-run/diff?path=${encodeURIComponent("restore.txt")}`,
    );
    expect(diffed.status).toBe(200);
    expect(await diffed.json()).toMatchObject({
      diff: { path: "restore.txt", before: "original", after: "modified" },
    });

    const missingDiff = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/checkpoints/checkpoint-run/diff?path=${encodeURIComponent("missing.txt")}`,
    );
    expect(missingDiff.status).toBe(404);

    const restored = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/checkpoints/checkpoint-run/restore`,
      { method: "POST" },
    );
    expect(restored.status).toBe(200);
    expect((await restored.json() as { checkpoint: { status: string } }).checkpoint.status)
      .toBe("restored");
    expect(await readFile(file, "utf8")).toBe("original");

    const missing = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/checkpoints/unknown/restore`,
      { method: "POST" },
    );
    expect(missing.status).toBe(404);
  } finally {
    await server.close();
  }
});

function sessionWorkspaceKey(workspaceRoot: string): string {
  const identity = process.platform === "win32" ? workspaceRoot.toLocaleLowerCase() : workspaceRoot;
  return createHash("sha256").update(identity).digest("hex").slice(0, 24);
}
