import { describe, expect, it } from "bun:test";
import { createServiceToken, type PluginDefinition } from "@vibeharness/system";
import { createRuntime, createRuntimeFromManifest } from "../src/index.js";

describe("composition and dependency injection", () => {
  it("activates a waiting plugin when a required service is added and deactivates it when removed", async () => {
    const baseToken = createServiceToken<{ value: string }>("di.base");
    const derivedToken = createServiceToken<string>("di.derived");
    let starts = 0;
    let stops = 0;
    const consumer: PluginDefinition = {
      name: "consumer",
      version: "1",
      inject: [baseToken],
      provides: [derivedToken],
      apply(context) {
        starts++;
        context.provide(derivedToken, context.get(baseToken).value.toUpperCase());
        context.effect(() => () => { stops++; });
      },
    };
    const runtime = await createRuntime({ plugins: [{ plugin: consumer }] });
    expect(runtime.getFiber("consumer")).toBeUndefined();
    const provider: PluginDefinition = {
      name: "provider",
      version: "1",
      provides: [baseToken],
      apply(context) { context.provide(baseToken, { value: "ready" }); },
    };
    await runtime.addPlugin(provider);
    expect(runtime.get(derivedToken)).toBe("READY");
    expect(starts).toBe(1);
    await runtime.removePlugin("provider");
    expect(stops).toBe(1);
    expect(runtime.getFiber("consumer")).toBeUndefined();
    await runtime.addPlugin({
      name: "provider-replacement", version: "1", provides: [baseToken],
      apply(context) { context.provide(baseToken, { value: "again" }); },
    });
    expect(runtime.get(derivedToken)).toBe("AGAIN");
    expect(starts).toBe(2);
    await runtime.dispose();
    expect(stops).toBe(2);
  });

  it("supports optional injection without blocking activation", async () => {
    const optionalToken = createServiceToken<string>("di.optional");
    const resultToken = createServiceToken<boolean>("di.optional-result");
    const optionalPlugin: PluginDefinition = {
      name: "optional-consumer",
      version: "1",
      optionalInject: [optionalToken],
      provides: [resultToken],
      apply(context) { context.provide(resultToken, context.has(optionalToken)); },
    };
    const runtime = await createRuntime({ plugins: [{ plugin: optionalPlugin }] });
    expect(runtime.get(resultToken)).toBe(false);
    await runtime.dispose();
  });

  it("detects dependency cycles before activating plugins", async () => {
    const firstToken = createServiceToken<string>("cycle.first");
    const secondToken = createServiceToken<string>("cycle.second");
    const first: PluginDefinition = { name: "first", version: "1", inject: [secondToken], provides: [firstToken], apply() {} };
    const second: PluginDefinition = { name: "second", version: "1", inject: [firstToken], provides: [secondToken], apply() {} };
    await expect(createRuntime({ plugins: [{ plugin: first }, { plugin: second }] })).rejects.toThrow("dependency cycle");
  });

  it("loads a declarative manifest and honors named dependencies and disabled entries", async () => {
    const providerToken = createServiceToken<number>("manifest.number");
    const resultToken = createServiceToken<number>("manifest.result");
    const provider: PluginDefinition = {
      name: "manifest.provider", version: "1", provides: [providerToken],
      apply(context) { context.provide(providerToken, 21); },
    };
    const consumer: PluginDefinition = {
      name: "manifest.consumer", version: "1", provides: [resultToken],
      apply(context) { context.provide(resultToken, context.get(providerToken) * 2); },
    };
    const disabled: PluginDefinition = { name: "manifest.disabled", version: "1", apply() {} };
    const runtime = await createRuntimeFromManifest({ plugins: [
      { name: consumer.name, dependsOn: [provider.name] },
      { name: provider.name },
      { name: disabled.name, enabled: false },
    ] }, new Map([[provider.name, provider], [consumer.name, consumer], [disabled.name, disabled]]));
    expect(runtime.get(resultToken)).toBe(42);
    expect(runtime.getFiber(disabled.name)).toBeUndefined();
    await runtime.setPluginEnabled(disabled.name, true);
    expect(runtime.getFiber(disabled.name)?.state).toBe("active");
    await runtime.dispose();
  });
});
