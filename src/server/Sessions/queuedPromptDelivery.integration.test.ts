import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { appendQueuedPrompt, readQueuedPrompts } from "@vibeharness/agent";
import { startServer } from "../server.js";

test("a recovered prompt is recorded before it is removed from the queue", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-queued-prompt-"));
  const keys = ["VIBEHARNESS_WORKSPACE_ROOT", "VIBEHARNESS_CONFIG_DIR", "VIBEHARNESS_CREDENTIALS_KEY", "XDG_DATA_HOME"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "33".repeat(32);
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(process.env.VIBEHARNESS_WORKSPACE_ROOT, { recursive: true });
  const provider = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch() {
      const events = [
        { type: "response.output_text.delta", delta: "Done." },
        { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 2 } } },
      ];
      return new Response(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const server = await startServer({ port: 0, mcpHomeDirectory: join(root, "home") });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: object) => fetch(`${base}${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const registered = await post("/api/providers", {
      name: "Queue mock", baseUrl: `http://127.0.0.1:${provider.port}/v1`, apiKey: "mock-key", models: [{ id: "mock" }],
    });
    expect(registered.status).toBe(200);
    const { provider: saved } = await registered.json() as { provider: { id: string } };
    const created = await post("/api/sessions", {});
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };
    const workspace = resolve(process.env.VIBEHARNESS_WORKSPACE_ROOT);
    const identity = process.platform === "win32" ? workspace.toLocaleLowerCase() : workspace;
    const key = createHash("sha256").update(identity).digest("hex").slice(0, 24);
    const directory = join(process.env.XDG_DATA_HOME, "VibeHarness", "workspaces", key, "sessions");
    await appendQueuedPrompt(directory, session.id, { id: "recovered", text: "Continue here." });
    const mismatch = await post(`/api/sessions/${session.id}/run`, { message: "Changed", queuedPromptId: "recovered" });
    expect(mismatch.status).toBe(409);
    expect(await readQueuedPrompts(directory, session.id)).toHaveLength(1);
    const run = await post(`/api/sessions/${session.id}/run`, {
      message: "Continue here.", queuedPromptId: "recovered", model: `custom/${saved.id}/mock`, permissionMode: "full",
    });
    expect(run.status).toBe(200);
    expect(await run.text()).toContain('"type":"done"');
    const detail = await fetch(`${base}/api/sessions/${session.id}`).then((response) => response.json()) as {
      session: { messages: Array<{ role: string; content: string }>; queuedPrompts: unknown[] };
    };
    expect(detail.session.messages).toContainEqual(expect.objectContaining({ role: "user", content: "Continue here." }));
    expect(detail.session.queuedPrompts).toEqual([]);
    expect(await readQueuedPrompts(directory, session.id)).toEqual([]);
  } finally {
    await server.close();
    provider.stop(true);
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
