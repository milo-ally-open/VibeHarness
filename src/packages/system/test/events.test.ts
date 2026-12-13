import { describe, expect, it } from "bun:test";
import { createEventToken, PluginKernel, type PluginDefinition } from "../src/index.js";

describe("typed event dispatch", () => {
  it("dispatches serial, parallel, waterfall, and bail handlers in deterministic order", async () => {
    const kernel = new PluginKernel();
    const order: string[] = [];
    const serial = createEventToken<string>("events.serial", "serial");
    const emit = createEventToken<string>("events.emit", "emit");
    const parallel = createEventToken<string>("events.parallel", "parallel");
    const waterfall = createEventToken<string, string, "waterfall">("events.waterfall", "waterfall");
    const bail = createEventToken<string, string, "bail">("events.bail", "bail");
    const plugin: PluginDefinition = {
      name: "event-listener",
      version: "1",
      apply(context) {
        context.on(serial, async () => { await Promise.resolve(); order.push("serial-1"); });
        context.on(serial, () => { order.push("serial-2"); });
        context.on(emit, () => { order.push("emit"); });
        context.on(parallel, async () => { order.push("parallel-1"); });
        context.on(parallel, async () => { order.push("parallel-2"); });
        context.on(waterfall, async (value, next) => next(`${value}:a`));
        context.on(waterfall, (value, next) => next(`${value}:b`));
        context.on(bail, () => undefined);
        context.on(bail, () => "stop");
        context.on(bail, () => "late");
      },
    };
    const fiber = await kernel.mount(plugin);
    await kernel.events.dispatch(serial, "go");
    expect(order).toEqual(["serial-1", "serial-2"]);
    const emitter = await kernel.mount({ name: "emitter", version: "1", apply(context) { context.emit(emit, "go"); } });
    for (let attempt = 0; !order.includes("emit") && attempt < 50; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(order).toContain("emit");
    await emitter.dispose();
    await kernel.events.dispatch(parallel, "go");
    expect(order.slice(3).sort()).toEqual(["parallel-1", "parallel-2"]);
    await expect(kernel.events.dispatch(waterfall, "start")).resolves.toBe("start:a:b");
    await expect(kernel.events.dispatch(bail, "go")).resolves.toBe("stop");
    await fiber.dispose();
    await kernel.events.dispatch(serial, "after-dispose");
    expect(order).toHaveLength(5);
  });
});
