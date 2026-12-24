import { describe, expect, it } from "bun:test";
import { ApprovalBroker, type ApprovalRequestEvent } from "./approvalBroker.js";

describe("ApprovalBroker subagent routing", () => {
  it("routes nested child approvals to the root conversation and preserves the source", async () => {
    const broker = new ApprovalBroker(1_000);
    const unlinkParent = broker.linkSession("child", "root");
    const unlinkChild = broker.linkSession("grandchild", "child");
    let event: ApprovalRequestEvent | undefined;
    broker.subscribe((request) => { event = request; });
    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt" },
      context: { runId: "nested-run", sessionId: "grandchild" },
    });
    expect(event).toMatchObject({ sessionId: "root", sourceSessionId: "grandchild" });
    expect(await broker.resolve(event!.approvalId, true)).toBe(true);
    expect(await decision).toBe(true);
    unlinkChild();
    unlinkParent();
    broker.close();
  });

  it("routes child tool approvals back to the owning parent session", async () => {
    const broker = new ApprovalBroker(1_000);
    const unlink = broker.linkSession("subagent-child", "parent-session");
    let approvalId: string | undefined;
    let approvedSession: string | undefined;
    let sourceSessionId: string | undefined;
    let settled: { approved: boolean; reason: string } | undefined;
    const unsubscribe = broker.subscribe((event) => {
      approvalId = event.approvalId;
      approvedSession = event.sessionId;
      sourceSessionId = event.sourceSessionId;
    });
    const unsubscribeSettled = broker.subscribeSettled((event) => {
      settled = { approved: event.approved, reason: event.reason };
    });

    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt" },
      context: { runId: "child-run", sessionId: "subagent-child" },
    });

    expect(approvedSession).toBe("parent-session");
    expect(sourceSessionId).toBe("subagent-child");
    expect(approvalId).toBeDefined();
    expect(approvalId ? await broker.resolve(approvalId, true) : false).toBe(true);
    expect(await decision).toBe(true);
    expect(settled).toEqual({ approved: true, reason: "user" });

    unsubscribe();
    unsubscribeSettled();
    unlink();
    broker.close();
  });

  it("denies unanswered approval requests when the host timeout expires", async () => {
    const broker = new ApprovalBroker(5);
    let settled: { approved: boolean; reason: string } | undefined;
    broker.subscribeSettled((event) => {
      settled = { approved: event.approved, reason: event.reason };
    });
    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt" },
      context: { runId: "timed-run", sessionId: "timed-session" },
    });
    expect(await decision).toBe(false);
    expect(settled).toEqual({ approved: false, reason: "timeout" });
    broker.close();
  });

  it("includes an optional file preview in the approval event", async () => {
    const broker = new ApprovalBroker(1_000);
    let event: ApprovalRequestEvent | undefined;
    broker.subscribe((request) => { event = request; });
    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt", content: "updated" },
      context: { runId: "preview-run", sessionId: "preview-session" },
    }, "--- a/report.txt\n+++ b/report.txt\n@@\n+ updated");

    expect(event?.preview).toContain("+ updated");
    expect(await broker.resolve(event!.approvalId, false)).toBe(true);
    expect(await decision).toBe(false);
    broker.close();
  });

  it("lists pending approvals for renderer recovery and removes resolved requests", async () => {
    const broker = new ApprovalBroker(1_000);
    let approvalId = "";
    broker.subscribe((event) => { approvalId = event.approvalId; });
    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt" },
      context: { runId: "recovery-run", sessionId: "recovery-session" },
    });

    expect(broker.listPending()).toHaveLength(1);
    expect(broker.listPending()[0]).toMatchObject({
      approvalId,
      runId: "recovery-run",
      sessionId: "recovery-session",
      tool: "write",
    });
    expect(await broker.resolve(approvalId, false)).toBe(true);
    expect(await decision).toBe(false);
    expect(broker.listPending()).toEqual([]);
    broker.close();
  });

  it("exposes risk and only offers remembered approval for unclassified exec commands", async () => {
    const broker = new ApprovalBroker(1_000);
    const events: ApprovalRequestEvent[] = [];
    broker.subscribe((event) => events.push(event));
    const safe = broker.request({
      tool: "exec",
      arguments: { command: "bun run test" },
      context: { runId: "safe-run", sessionId: "safe-session" },
    });
    const safeId = events[0]?.approvalId;
    expect(events[0]?.remember).toEqual({ kind: "command-prefix", value: "bun run test" });
    expect(await broker.resolve(safeId!, true)).toBe(true);
    expect(await safe).toBe(true);

    const risky = broker.request({
      tool: "exec",
      arguments: { command: "git reset --hard HEAD" },
      context: { runId: "risky-run", sessionId: "risky-session" },
    });
    const riskyEvent = events.find((event) => event.runId === "risky-run");
    expect(riskyEvent?.remember).toBeUndefined();
    expect(riskyEvent?.risk).toMatchObject({ level: "high", categories: ["destructive_git"] });
    await broker.resolve(riskyEvent!.approvalId, false);
    expect(await risky).toBe(false);
    broker.close();
  });

  it("rolls back a remembered rule if the request is cancelled before approval resolves", async () => {
    const broker = new ApprovalBroker(1_000);
    const controller = new AbortController();
    let approvalId = "";
    broker.subscribe((event) => { approvalId = event.approvalId; });
    const decision = broker.request({
      tool: "exec",
      arguments: { command: "bun run test" },
      context: { runId: "abort-run", sessionId: "abort-session", signal: controller.signal },
    });
    let rolledBack = false;
    let settledReason = "";
    broker.subscribeSettled((event) => { settledReason = event.reason; });
    const resolution = broker.resolve(approvalId, true, async () => async () => {
      rolledBack = true;
    });
    controller.abort();
    expect(await resolution).toBe(true);
    expect(await decision).toBe(false);
    expect(rolledBack).toBe(true);
    expect(settledReason).toBe("cancelled");
    broker.close();
  });

  it("cancels an approval that is still saving its side effect when the broker closes", async () => {
    const broker = new ApprovalBroker(1_000);
    let approvalId = "";
    broker.subscribe((event) => { approvalId = event.approvalId; });
    const decision = broker.request({
      tool: "exec",
      arguments: { command: "bun run test" },
      context: { runId: "closing-run", sessionId: "closing-session" },
    });
    let finishPreparation!: (rollback: () => Promise<void>) => void;
    const preparation = new Promise<() => Promise<void>>((resolve) => {
      finishPreparation = resolve;
    });
    let rolledBack = false;
    const resolution = broker.resolve(approvalId, true, () => preparation);

    await Promise.resolve();
    broker.close();
    finishPreparation(async () => { rolledBack = true; });

    expect(await resolution).toBe(true);
    expect(await decision).toBe(false);
    expect(rolledBack).toBe(true);
    expect(broker.listPending()).toEqual([]);
  });
});
