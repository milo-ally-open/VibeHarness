import { expect, test } from "bun:test";
import { createToolExecutionMiddlewareRegistry } from "./toolMiddleware.js";

test("execution middleware registry preserves registration order and unloads inactive owners", async () => {
  let ownerActive = true;
  const registry = createToolExecutionMiddlewareRegistry();
  const events: string[] = [];
  const first = registry.register(async (_call, next) => {
    events.push("before:first");
    const result = await next();
    events.push("after:first");
    return result;
  });
  registry.register(async (_call, next) => {
    events.push("before:owned");
    const result = await next();
    events.push("after:owned");
    return result;
  }, {
    pluginName: "middleware.test",
    instanceId: "middleware-test",
    isActive: () => ownerActive,
  });

  const registered = registry.list();
  let invoke = async () => ({ content: "tool result" });
  for (const middleware of [...registered].reverse()) {
    const next = invoke;
    invoke = () => middleware({
      tool: "write",
      arguments: { path: "a.ts" },
      context: { runId: "run", sessionId: "session" },
      surface: "task",
    }, next);
  }

  await expect(invoke()).resolves.toEqual({ content: "tool result" });
  expect(events).toEqual([
    "before:first",
    "before:owned",
    "after:owned",
    "after:first",
  ]);

  events.length = 0;
  ownerActive = false;
  await expect(registry.list()).toHaveLength(1);
  first.dispose();
  await expect(registry.list()).toEqual([]);
});
