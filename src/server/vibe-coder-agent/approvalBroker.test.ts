import { describe, expect, it } from "bun:test";
import { ApprovalBroker } from "./approvalBroker.js";

describe("ApprovalBroker subagent routing", () => {
  it("routes child tool approvals back to the owning parent session", async () => {
    const broker = new ApprovalBroker(1_000);
    const unlink = broker.linkSession("subagent-child", "parent-session");
    let approvalId: string | undefined;
    let approvedSession: string | undefined;
    const unsubscribe = broker.subscribe((event) => {
      approvalId = event.approvalId;
      approvedSession = event.sessionId;
    });

    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt" },
      context: { runId: "child-run", sessionId: "subagent-child" },
    });

    expect(approvedSession).toBe("parent-session");
    expect(approvalId).toBeDefined();
    expect(approvalId ? broker.resolve(approvalId, true) : false).toBe(true);
    expect(await decision).toBe(true);

    unsubscribe();
    unlink();
    broker.close();
  });

  it("denies unanswered approval requests when the host timeout expires", async () => {
    const broker = new ApprovalBroker(5);
    const decision = broker.request({
      tool: "write",
      arguments: { path: "report.txt" },
      context: { runId: "timed-run", sessionId: "timed-session" },
    });
    expect(await decision).toBe(false);
    broker.close();
  });
});
