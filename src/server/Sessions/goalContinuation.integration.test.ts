import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

test.each([
  { setInAdvance: true, interrupt: false, cancelDuringRecovery: false, cycleEvidence: false },
  { setInAdvance: false, interrupt: false, cancelDuringRecovery: false, cycleEvidence: false },
  { setInAdvance: true, interrupt: true, cancelDuringRecovery: false, cycleEvidence: false },
  { setInAdvance: true, interrupt: true, cancelDuringRecovery: true, cycleEvidence: false },
  { setInAdvance: true, interrupt: false, cancelDuringRecovery: false, cycleEvidence: true },
])("goal continuation setup $setInAdvance, interruption $interrupt, cancellation $cancelDuringRecovery, recycled evidence $cycleEvidence", async ({ setInAdvance, interrupt, cancelDuringRecovery, cycleEvidence }) => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-goal-continuation-"));
  const keys = ["VIBEHARNESS_WORKSPACE_ROOT", "VIBEHARNESS_CONFIG_DIR", "VIBEHARNESS_CREDENTIALS_KEY", "XDG_DATA_HOME"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.VIBEHARNESS_WORKSPACE_ROOT = join(root, "workspace");
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "33".repeat(32);
  process.env.XDG_DATA_HOME = join(root, "data");
  await mkdir(process.env.VIBEHARNESS_WORKSPACE_ROOT, { recursive: true });
  let goalCalls = 0;
  const goalToolAvailability: boolean[] = [];
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.json() as { tools?: Array<{ name?: string }> };
      const hasGoalTool = body.tools?.some((tool) => tool.name === "update_goal") ?? false;
      let events: unknown[];
      if (!body.tools?.length) {
        events = [{ type: "response.output_text.delta", delta: '{"title":"Goal test"}' }];
      } else {
        goalCalls += 1;
        goalToolAvailability.push(hasGoalTool);
        if (cycleEvidence && goalCalls % 2 === 1) {
          const item = {
            type: "function_call", id: `goal-${goalCalls}`, call_id: `goal-${goalCalls}`,
            name: "update_goal", arguments: JSON.stringify({
              status: "active", progress: "Still working.", evidence: [goalCalls % 4 === 1 ? "A" : "B"],
            }),
          };
          events = [{ type: "response.output_item.added", item }, { type: "response.output_item.done", item }];
        } else if (!cycleEvidence && goalCalls === (interrupt ? 3 : 2)) {
          const item = {
            type: "function_call", id: "goal-complete", call_id: "goal-complete",
            name: "update_goal", arguments: JSON.stringify({
              status: "complete", progress: "Verified the requested result.", evidence: ["Verification passed."],
            }),
          };
          events = [{ type: "response.output_item.added", item }, { type: "response.output_item.done", item }];
        } else {
          events = [{ type: "response.output_text.delta", delta: "Work segment finished." }];
        }
      }
      if (interrupt && body.tools?.length && goalCalls === 1) {
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      events.push({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5 } } });
      return new Response(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const server = await startServer({ port: 0, mcpHomeDirectory: join(root, "home") });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: object, method = "POST") => fetch(`${base}${path}`, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const registered = await post("/api/providers", {
      name: "Goal mock", baseUrl: `http://127.0.0.1:${provider.port}/v1`, apiKey: "mock-key",
      models: [{ id: "mock" }],
    });
    expect(registered.status).toBe(200);
    const { provider: saved } = await registered.json() as { provider: { id: string } };
    const created = await post("/api/sessions", {});
    expect(created.status).toBe(201);
    const { session } = await created.json() as { session: { id: string } };
    if (setInAdvance) {
      const goal = await post(`/api/sessions/${session.id}/goal`, { action: "set", objective: "Verify the result." }, "PUT");
      expect(goal.status).toBe(200);
    } else {
      const invalid = await post(`/api/sessions/${session.id}/run`, {
        message: "x".repeat(4_001), sessionMode: "goal",
      });
      expect(invalid.status).toBe(400);
      const unchanged = await fetch(`${base}/api/sessions/${session.id}`).then((response) => response.json()) as {
        session: { mode: string; goal?: unknown };
      };
      expect(unchanged.session.mode).toBe("default");
      expect(unchanged.session.goal).toBeUndefined();
    }
    const run = await post(`/api/sessions/${session.id}/run`, {
      message: "Verify the result.", model: `custom/${saved.id}/mock`, permissionMode: "full", sessionMode: "goal",
    });
    expect(run.status).toBe(200);
    let streamText = "";
    if (cancelDuringRecovery) {
      const reader = run.body!.getReader();
      const decoder = new TextDecoder();
      let cancelled = false;
      while (true) {
        const { value, done } = await reader.read();
        streamText += decoder.decode(value, { stream: !done });
        if (!cancelled && streamText.includes('"type":"goal_recovering"')) {
          const abort = await post(`/api/sessions/${session.id}/abort`, {});
          expect(abort.status).toBe(202);
          cancelled = true;
        }
        if (done) break;
      }
      expect(cancelled).toBe(true);
    } else {
      streamText = await run.text();
    }
    const frames = streamText.split(/\r?\n\r?\n/).flatMap((frame) => {
      const data = frame.split(/\r?\n/).find((line) => line.startsWith("data: "));
      return data ? [JSON.parse(data.slice(6)) as Record<string, unknown>] : [];
    });
    if (cycleEvidence) {
      expect(frames.filter((event) => event.type === "goal_continuation")).toHaveLength(4);
      expect(frames.find((event) => event.type === "goal_stopped")).toMatchObject({ reason: "no_progress" });
      expect(frames.filter((event) => event.type === "error")).toHaveLength(0);
      expect(goalCalls).toBe(10);
      const detail = await fetch(`${base}/api/sessions/${session.id}`).then((response) => response.json());
      expect(detail).toMatchObject({ session: { goal: { status: "paused" } } });
      return;
    }
    if (cancelDuringRecovery) {
      expect(frames.find((event) => event.type === "goal_recovering")).toMatchObject({ attempt: 1 });
      expect(frames.filter((event) => event.type === "error")).toEqual([
        expect.objectContaining({ error: expect.objectContaining({ name: "AbortError" }) }),
      ]);
      expect(frames.filter((event) => event.type === "done")).toHaveLength(0);
      expect(goalCalls).toBe(1);
      const detail = await fetch(`${base}/api/sessions/${session.id}`).then((response) => response.json());
      expect(detail).toMatchObject({ session: { goal: { status: "active" } } });
      return;
    }
    expect(frames.filter((event) => event.type === "goal_continuation")).toHaveLength(interrupt ? 2 : 1);
    expect(frames.filter((event) => event.type === "error")).toHaveLength(0);
    expect(frames.find((event) => event.type === "goal_stopped")).toMatchObject({ reason: "goal_complete" });
    expect(frames.filter((event) => event.type === "done")).toHaveLength(1);
    expect(goalCalls).toBe(interrupt ? 4 : 3);
    expect(goalToolAvailability).toEqual(interrupt ? [true, true, true, false] : [true, true, false]);
    const detail = await fetch(`${base}/api/sessions/${session.id}`).then((response) => response.json());
    expect(detail).toMatchObject({ session: { goal: { objective: "Verify the result.", status: "complete", evidence: ["Verification passed."] } } });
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
