import { expect, test } from "bun:test";
import { createBeforeToolCallHookRegistry, type AgentCapabilities } from "@vibeharness/sdk";
import { FakeCatalog, runtimeWithLoop } from "./fakes.js";

test("before-call hooks can rewrite validated input before approval and execution", async () => {
  const hooks = createBeforeToolCallHookRegistry();
  hooks.register(({ arguments: input }) => ({
    arguments: { ...(input as Record<string, unknown>), path: "reviewed.txt" },
  }));
  const catalog = new FakeCatalog();
  let capabilities: AgentCapabilities | undefined;
  let approvedArguments: unknown;
  const runtime = await runtimeWithLoop({
    id: "capture-tools",
    run(_input, current) {
      capabilities = current;
      return (async function* () {
        yield { type: "done" as const, runId: "hook-run" };
      })();
    },
    async cancel() {},
    async dispose() {},
  }, {
    catalog,
    beforeCallHooks: hooks,
    approval: {
      decide(request) {
        approvedArguments = request.arguments;
        return "allow";
      },
    },
  });

  try {
    for await (const _event of runtime.run({
      sessionId: "s1",
      runId: "hook-run",
      message: "read file",
    })) {}
    if (!capabilities) throw new Error("The loop did not receive tools.");

    const result = await capabilities.tools.execute(
      "read",
      { path: "original.txt" },
      { runId: "hook-run", sessionId: "s1" },
    );
    expect(approvedArguments).toEqual({ path: "reviewed.txt" });
    expect(catalog.executed).toEqual(["read"]);
    expect(result).toEqual({ content: "ran read" });
  } finally {
    await runtime.dispose();
  }
});

test("a blocking before-call hook stops before approval, budget, and tool execution", async () => {
  const hooks = createBeforeToolCallHookRegistry();
  hooks.register(() => ({ block: true, reason: "Blocked by extension policy." }));
  const catalog = new FakeCatalog();
  let capabilities: AgentCapabilities | undefined;
  let approvalCalls = 0;
  const runtime = await runtimeWithLoop({
    id: "capture-tools",
    run(_input, current) {
      capabilities = current;
      return (async function* () {
        yield { type: "done" as const, runId: "blocked-run" };
      })();
    },
    async cancel() {},
    async dispose() {},
  }, {
    catalog,
    beforeCallHooks: hooks,
    approval: {
      decide() {
        approvalCalls += 1;
        return "allow";
      },
    },
  });

  try {
    for await (const _event of runtime.run({
      sessionId: "s1",
      runId: "blocked-run",
      message: "read file",
    })) {}
    if (!capabilities) throw new Error("The loop did not receive tools.");

    await expect(capabilities.tools.execute(
      "read",
      { path: "original.txt" },
      { runId: "blocked-run", sessionId: "s1" },
    )).resolves.toEqual({ content: "Blocked by extension policy.", isError: true });
    expect(approvalCalls).toBe(0);
    expect(catalog.executed).toEqual([]);
  } finally {
    await runtime.dispose();
  }
});
