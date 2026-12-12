import { describe, expect, it } from "bun:test";
import { createEventToken, createServiceToken, PluginKernel, type PluginDefinition } from "../src/index.js";

describe("plugin lifecycle", () => {
  it("cleans effects and mounted children in reverse acquisition order", async () => {
    const kernel = new PluginKernel();
    const order: string[] = [];
    const child: PluginDefinition = {
      name: "child",
      version: "1",
      apply(context) {
        context.effect(() => {
          order.push("child setup");
          return () => { order.push("child cleanup"); };
        });
      },
    };
    const parent: PluginDefinition = {
      name: "parent",
      version: "1",
      async apply(context) {
        await context.mount(child);
        context.effect(() => {
          order.push("parent effect setup");
          return () => { order.push("parent effect cleanup"); };
        });
      },
    };
    const fiber = await kernel.mount(parent);
    expect(order).toEqual(["child setup", "parent effect setup"]);
    await fiber.dispose();
    await fiber.dispose();
    expect(order).toEqual(["child setup", "parent effect setup", "parent effect cleanup", "child cleanup"]);
    expect(fiber.state).toBe("disposed");
    expect(fiber.children).toHaveLength(0);
  });

  it("rolls back services, listeners, and effects when initialization fails", async () => {
    const kernel = new PluginKernel();
    const service = createServiceToken<{ value: number }>("test.rollback");
    const event = createEventToken<{ value: number }>("test.rollback.event", "serial");
    let cleaned = 0;
    let handled = 0;
    const broken: PluginDefinition = {
      name: "broken",
      version: "1",
      provides: [service],
      apply(context) {
        context.provide(service, { value: 7 });
        context.on(event, () => { handled++; });
        context.effect(() => () => { cleaned++; });
        context.effect(() => { throw new Error("effect setup failure"); });
      },
    };
    await expect(kernel.mount(broken)).rejects.toThrow("failed during activation");
    expect(kernel.services.has(service)).toBe(false);
    expect(cleaned).toBe(1);
    await kernel.events.dispatch(event, { value: 1 });
    expect(handled).toBe(0);
  });

  it("resolves child scope services before parent and global providers", async () => {
    const kernel = new PluginKernel();
    const token = createServiceToken<string>("scope.value");
    const event = createEventToken<string>("scope.event");
    let observed = "";
    const parent: PluginDefinition = {
      name: "scoped-parent",
      version: "1",
      provides: [token],
      async apply(context) {
        context.provide(token, "parent");
        await context.mount({
          name: "scoped-child",
          version: "1",
          provides: [token],
          apply(childContext) {
            childContext.provide(token, "child");
            observed = childContext.get(token);
          },
        });
        expect(context.get(token)).toBe("parent");
      },
    };
    const fiber = await kernel.mount(parent);
    expect(observed).toBe("child");
    await fiber.dispose();
    expect(kernel.services.has(token)).toBe(false);
    expect(event.id).toBe("scope.event");
  });

  it("waits for active operations to settle before quiescing", async () => {
    const kernel = new PluginKernel();
    const plugin: PluginDefinition = { name: "operation", version: "1", apply() {} };
    const fiber = await kernel.mount(plugin);
    let release: (() => void) | undefined;
    const operation = fiber.withOperation(() => new Promise<void>((resolve) => { release = resolve; }));
    const quiesce = fiber.quiesce(1_000);
    await Promise.resolve();
    expect(fiber.state).toBe("quiescing");
    release?.();
    await Promise.all([operation, quiesce]);
    expect(fiber.state).toBe("quiescing");
    fiber.resume();
    expect(fiber.state).toBe("active");
    await fiber.dispose();
  });

  it("awaits asynchronous cleanup and aggregates errors without skipping later disposers", async () => {
    const kernel = new PluginKernel();
    const order: string[] = [];
    const fiber = await kernel.mount({
      name: "async-cleanup", version: "1",
      apply(context) {
        context.effect(() => async () => {
          await Promise.resolve();
          order.push("async");
          throw new Error("cleanup failed");
        });
        context.effect(() => () => { order.push("last-acquired"); });
      },
    });
    await expect(fiber.dispose()).rejects.toBeInstanceOf(AggregateError);
    expect(order).toEqual(["last-acquired", "async"]);
    expect(fiber.state).toBe("disposed");
  });
});
