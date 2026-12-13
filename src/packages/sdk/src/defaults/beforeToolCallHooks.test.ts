import { expect, test } from "bun:test";
import { createBeforeToolCallHookRegistry } from "./beforeToolCallHooks.js";

test("before-call hooks preserve registration order and unload with their owner", () => {
  const registry = createBeforeToolCallHookRegistry();
  const calls: string[] = [];
  let active = true;
  const owner = {
    pluginName: "extension.sample",
    instanceId: "instance-1",
    isActive: () => active,
  };
  const first = registry.register(() => { calls.push("first"); }, owner);
  registry.register(() => { calls.push("second"); });

  for (const hook of registry.list()) void hook({
    tool: "write",
    arguments: {},
    context: { runId: "run-1", sessionId: "session-1" },
    surface: "task",
  });
  expect(calls).toEqual(["first", "second"]);

  active = false;
  expect(registry.list()).toHaveLength(1);
  first.dispose();
  expect(registry.list()).toHaveLength(1);
});
