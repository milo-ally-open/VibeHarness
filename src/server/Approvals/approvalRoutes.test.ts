import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalBroker } from "./approvalBroker.js";
import { createHostApprovalHandler } from "./permissionApproval.js";
import { sessionToolPermissionMode } from "./permissionMode.js";
import { startServer } from "../server.js";

const roots: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));

test("scheduled runs silently deny tools that would otherwise wait for approval", async () => {
  for (const permissionMode of ["read-only", "ask", "auto"] as const) {
    const broker = new ApprovalBroker(1_000);
    const handler = createHostApprovalHandler({
      broker,
      workspaceRoot: process.cwd(),
      permissionModeForSession: () => permissionMode,
      denyWithoutPromptForSession: (sessionId) => sessionId === "automation-session",
    });
    const allowed = await handler({
      tool: "exec",
      arguments: { command: "git reset --hard HEAD" },
      context: { runId: `automation-${permissionMode}`, sessionId: "automation-session" },
    });
    expect(allowed).toBe(false);
    expect(broker.listPending()).toEqual([]);
    broker.close();
  }

  const fullBroker = new ApprovalBroker(1_000);
  const fullHandler = createHostApprovalHandler({
    broker: fullBroker,
    workspaceRoot: process.cwd(),
    permissionModeForSession: () => "full",
    denyWithoutPromptForSession: () => true,
  });
  expect(await fullHandler({
    tool: "exec",
    arguments: { command: "git reset --hard HEAD" },
    context: { runId: "automation-full", sessionId: "automation-session" },
  })).toBe(true);
  expect(fullBroker.listPending()).toEqual([]);
  fullBroker.close();
});

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("ask-mode approval reaches the SSE client and an approved decision releases the tool gate", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-approval-route-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const broker = new ApprovalBroker(5_000);
  const server = await startServer({ port: 0, approvalBroker: broker });
  const controller = new AbortController();
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const invalidMode = await fetch(`${baseUrl}/api/sessions/unknown/child-permission`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permissionMode: "invalid" }),
    });
    expect(invalidMode.status).toBe(400);
    const unknownChild = await fetch(`${baseUrl}/api/sessions/unknown/child-permission`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permissionMode: "ask" }),
    });
    expect(unknownChild.status).toBe(404);
    const stream = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    let buffer = "";
    const readEvent = async (expected: string) => {
      const timeout = setTimeout(() => controller.abort(), 3_000);
      try {
        while (true) {
          const separator = buffer.search(/\r?\n\r?\n/);
          if (separator >= 0) {
            const frame = buffer.slice(0, separator);
            buffer = buffer.slice(separator).replace(/^\r?\n\r?\n/, "");
            const event = /^event:\s*(.+)$/m.exec(frame)?.[1]?.trim();
            if (event !== expected) continue;
            const data = frame.split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart())
              .join("\n");
            return JSON.parse(data) as Record<string, unknown>;
          }
          const chunk = await reader.read();
          if (chunk.done) throw new Error(`SSE ended before '${expected}'.`);
          buffer += new TextDecoder().decode(chunk.value, { stream: true });
        }
      } finally {
        clearTimeout(timeout);
      }
    };

    // The bodyless GET request must not be mistaken for a disconnected SSE client.
    await Bun.sleep(60);
    const approvalEvent = readEvent("approval");
    const approveTool = createHostApprovalHandler({
      broker,
      workspaceRoot: workspace,
      permissionModeForSession: (sessionId) => sessionToolPermissionMode(sessionId, new Map([
        ["parent-session", "full" as const],
      ])),
    });
    let approvalId = "";
    const toolGate = approveTool({
      tool: "write",
      arguments: { path: "approval-test.txt", content: "approved" },
      context: { runId: "approval-route-run", sessionId: "approval-route-session" },
    });
    const approval = await approvalEvent;
    const pending = await fetch(`${baseUrl}/api/approvals/pending`)
      .then((response) => response.json()) as { approvals: Array<{ approvalId: string; tool: string }> };
    approvalId = pending.approvals[0]?.approvalId ?? "";
    expect(pending.approvals).toHaveLength(1);
    expect(pending.approvals[0]?.tool).toBe("write");
    expect(approval).toMatchObject({ approvalId, tool: "write" });

    const decision = await fetch(`${baseUrl}/api/approvals/${encodeURIComponent(approvalId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approved: true }),
    });
    expect(decision.status).toBe(200);
    expect(await decision.json()).toEqual({ resolved: true });
    expect(await readEvent("approval_resolved")).toMatchObject({ approvalId, approved: true });
    expect(await toolGate).toBe(true);
    expect(await fetch(`${baseUrl}/api/approvals/pending`).then((response) => response.json()))
      .toEqual({ approvals: [] });
    await Bun.sleep(50);
  } finally {
    controller.abort();
    await server.close();
  }
}, 20_000);

test("child approval is visible to the parent session and the parent decision releases the child tool", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-child-approval-route-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const broker = new ApprovalBroker(5_000);
  const unlink = broker.linkSession("child-session", "parent-session");
  const server = await startServer({ port: 0, approvalBroker: broker });
  const controller = new AbortController();
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const stream = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    let buffer = "";
    const approvalEvent = (async () => {
      const timeout = setTimeout(() => controller.abort(), 3_000);
      try {
        while (true) {
          const separator = buffer.search(/\r?\n\r?\n/);
          if (separator >= 0) {
            const frame = buffer.slice(0, separator);
            buffer = buffer.slice(separator).replace(/^\r?\n\r?\n/, "");
            if (/^event:\s*approval\s*$/m.test(frame)) {
              const data = frame.split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trimStart())
                .join("\n");
              return JSON.parse(data) as Record<string, unknown>;
            }
            continue;
          }
          const chunk = await reader.read();
          if (chunk.done) throw new Error("SSE ended before the child approval event.");
          buffer += new TextDecoder().decode(chunk.value, { stream: true });
        }
      } finally {
        clearTimeout(timeout);
      }
    })();
    await Bun.sleep(60);
    const approvalCreated = new Promise<import("./approvalBroker.js").ApprovalRequestEvent>((resolve) => {
      const unsubscribe = broker.subscribe((approval) => {
        unsubscribe();
        resolve(approval);
      });
    });
    const approveTool = createHostApprovalHandler({
      broker,
      workspaceRoot: workspace,
      permissionModeForSession: (sessionId) => sessionToolPermissionMode(sessionId, new Map([
        ["parent-session", "full" as const],
      ])),
    });
    const childTool = approveTool({
      tool: "write",
      arguments: { path: "child-output.txt", content: "approved by parent" },
      context: { runId: "child-approval-run", sessionId: "child-session" },
    });

    const request = await approvalCreated;
    expect(request).toMatchObject({ sourceSessionId: "child-session", sessionId: "parent-session", tool: "write" });
    const rendererApproval = await approvalEvent;
    expect(rendererApproval).toMatchObject({
      approvalId: request.approvalId,
      sourceSessionId: "child-session",
      sessionId: "parent-session",
      tool: "write",
    });
    const pending = await fetch(`${baseUrl}/api/approvals/pending`)
      .then((response) => response.json()) as { approvals: Array<{ approvalId: string; sourceSessionId?: string; sessionId?: string }> };
    expect(pending.approvals).toHaveLength(1);
    expect(pending.approvals[0]).toMatchObject({ approvalId: request.approvalId, sourceSessionId: "child-session", sessionId: "parent-session" });

    const decision = await fetch(`${baseUrl}/api/approvals/${encodeURIComponent(request.approvalId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approved: true }),
    });
    expect(decision.status).toBe(200);
    expect(await childTool).toBe(true);
    expect(await fetch(`${baseUrl}/api/approvals/pending`).then((response) => response.json()))
      .toEqual({ approvals: [] });
    // The server journals approval decisions asynchronously; keep the isolated
    // data directory alive until that append has had time to finish.
    await Bun.sleep(60);
  } finally {
    controller.abort();
    unlink();
    broker.close();
    await server.close();
  }
}, 20_000);

test("read-only mode lets the user approve a single mutation explicitly", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-only-approval-"));
  roots.push(root);
  const broker = new ApprovalBroker(5_000);
  let approvalId = "";
  let resolveApprovalCreated!: () => void;
  const approvalCreated = new Promise<void>((resolve) => { resolveApprovalCreated = resolve; });
  broker.subscribe((approval) => {
    approvalId = approval.approvalId;
    resolveApprovalCreated();
  });
  const approveTool = createHostApprovalHandler({
    broker,
    workspaceRoot: root,
    permissionModeForSession: () => "read-only",
  });

  const decision = approveTool({
    tool: "write",
    arguments: { path: "read-only-denied.txt", content: "must not be written" },
    context: {
      runId: "read-only-run",
      sessionId: "read-only-session",
      toolCallId: "read-only-call",
    },
  });
  await approvalCreated;
  expect(approvalId).not.toBe("");
  expect(broker.listPending()).toHaveLength(1);
  expect(await broker.resolve(approvalId, true)).toBe(true);
  expect(await decision).toBe(true);
  expect(broker.listPending()).toEqual([]);
  broker.close();
});

test("full permission mode executes without creating an approval prompt", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-full-approval-"));
  roots.push(root);
  const broker = new ApprovalBroker(5_000);
  const requests: unknown[] = [];
  broker.subscribe((request) => requests.push(request));
  const approveTool = createHostApprovalHandler({
    broker,
    workspaceRoot: root,
    permissionModeForSession: () => "full",
  });

  expect(await approveTool({
    tool: "write",
    arguments: { path: "full-mode.txt", content: "allowed" },
    context: { runId: "full-mode-run", sessionId: "full-mode-child" },
  })).toBe(true);
  expect(requests).toEqual([]);
  expect(broker.listPending()).toEqual([]);
  broker.close();
});

test("refreshes a file approval preview when the target changes before approval", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-stale-approval-"));
  roots.push(root);
  const target = join(root, "approval-target.txt");
  await writeFile(target, "before", "utf8");
  const broker = new ApprovalBroker(5_000);
  const approvals: Array<{ approvalId: string; preview: string | undefined }> = [];
  let notify!: () => void;
  let nextApproval = new Promise<void>((resolve) => { notify = resolve; });
  broker.subscribe((event) => {
    approvals.push({ approvalId: event.approvalId, preview: event.preview });
    notify();
  });
  const approveTool = createHostApprovalHandler({
    broker,
    workspaceRoot: root,
    permissionModeForSession: () => "ask",
  });

  const decision = approveTool({
    tool: "write",
    arguments: { path: "approval-target.txt", content: "agent update" },
    context: { runId: "stale-approval-run", sessionId: "stale-approval-session" },
  });
  await nextApproval;
  expect(approvals).toHaveLength(1);
  await writeFile(target, "external update", "utf8");
  const firstId = approvals[0]!.approvalId;
  nextApproval = new Promise<void>((resolve) => { notify = resolve; });
  expect(await broker.resolve(firstId, true)).toBe(true);
  await nextApproval;
  expect(approvals).toHaveLength(2);
  expect(approvals[1]?.preview).toContain("external update");
  const secondId = approvals[1]!.approvalId;
  expect(await broker.resolve(secondId, true)).toBe(true);
  expect(await decision).toBe(true);
  expect(await readFile(target, "utf8")).toBe("external update");
  broker.close();
});

test("plan mode blocks every approval-requesting mutation", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-plan-approval-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  const broker = new ApprovalBroker(100);
  const approveTool = createHostApprovalHandler({
    broker,
    workspaceRoot: root,
    permissionModeForSession: () => "full",
    sessionModeForSession: () => "plan",
  });

  expect(await approveTool({
    tool: "write",
    arguments: { path: "plans/implementation.md", content: "plan" },
    context: { runId: "plan-run", sessionId: "plan-session" },
  })).toBe(false);
  expect(await approveTool({
    tool: "write",
    arguments: { path: "plans/../src/app.ts", content: "unsafe" },
    context: { runId: "plan-run", sessionId: "plan-session" },
  })).toBe(false);
  expect(await approveTool({
    tool: "edit",
    arguments: { path: "src/app.ts", oldText: "x", newText: "y" },
    context: { runId: "plan-run", sessionId: "plan-session" },
  })).toBe(false);
  expect(await approveTool({
    tool: "multi_edit",
    arguments: { edits: [
      { path: "plans/implementation.md", oldText: "x", newText: "y" },
      { path: "src/app.ts", oldText: "x", newText: "y" },
    ] },
    context: { runId: "plan-run", sessionId: "plan-session" },
  })).toBe(false);
  expect(await approveTool({
    tool: "exec",
    arguments: { command: "echo unsafe in plan mode" },
    context: { runId: "plan-run", sessionId: "plan-session" },
  })).toBe(false);
  expect(broker.listPending()).toHaveLength(0);
  broker.close();
});
