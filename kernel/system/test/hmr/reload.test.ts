import { describe, expect, it } from "bun:test";
import { ModelProviderToken, type ModelProvider } from "@vibeharness/model";
import { createEventToken, createServiceToken, type PluginDefinition } from "@vibeharness/system";
import { ReloadManager } from "@vibeharness/system/hmr";
import { createRuntime } from "@vibeharness/runtime";

function model(id: string): ModelProvider {
  return {
    id,
    async listModels() { return [{ id, displayName: id, provider: "test" }]; },
    async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: "test" }; },
    async *generate() { yield { type: "done" }; },
  };
}

function modelPlugin(version: string, value: string, onCleanup: () => void = () => {}): PluginDefinition {
  return {
    name: "test.model",
    version,
    provides: [ModelProviderToken],
    apply(context) {
      context.provide(ModelProviderToken, model(value));
      context.effect(() => onCleanup);
    },
  };
}

describe("transactional plugin reload", () => {
  it("keeps the old plugin and unrelated fibers when a candidate fails, then supports repeated replacement", async () => {
    let runtime: Awaited<ReturnType<typeof createRuntime>>;
    const oldCleanups: string[] = [];
    const unrelatedToken = createServiceToken<string>("hmr.unrelated");
    const unrelated: PluginDefinition = {
      name: "test.unrelated", version: "1", provides: [unrelatedToken],
      apply(context) { context.provide(unrelatedToken, "still here"); },
    };
    runtime = await createRuntime({ plugins: [
      { plugin: modelPlugin("1", "old", () => { oldCleanups.push("old"); }) },
      { plugin: unrelated },
    ] });
    const originalFiber = runtime.getFiber("test.model");
    const unrelatedFiber = runtime.getFiber("test.unrelated");
    expect(runtime.get(ModelProviderToken).id).toBe("old");
    let visibleDuringCandidate = "";
    const badCandidate: PluginDefinition = {
      name: "test.model", version: "broken", provides: [ModelProviderToken],
      apply(context) {
        context.provide(ModelProviderToken, model("partial"));
        visibleDuringCandidate = runtime.get(ModelProviderToken).id;
        context.effect(() => () => { oldCleanups.push("candidate"); });
        context.effect(() => { throw new Error("bad candidate"); });
      },
    };
    const diagnostics: unknown[] = [];
    const hmr = new ReloadManager(runtime, { onDiagnostic: (error) => diagnostics.push(error) });
    await expect(hmr.reload("test.model", badCandidate)).rejects.toThrow("failed initialization");
    expect(visibleDuringCandidate).toBe("old");
    expect(runtime.get(ModelProviderToken).id).toBe("old");
    expect(runtime.getFiber("test.model")).toBe(originalFiber);
    expect(runtime.getFiber("test.unrelated")).toBe(unrelatedFiber);
    expect(oldCleanups).toEqual(["candidate"]);
    expect(diagnostics).toHaveLength(1);

    await hmr.reload("test.model", modelPlugin("2", "new", () => { oldCleanups.push("v2"); }));
    expect(runtime.get(ModelProviderToken).id).toBe("new");
    expect(originalFiber?.state).toBe("disposed");
    expect(runtime.getFiber("test.unrelated")).toBe(unrelatedFiber);
    await hmr.reload("test.model", modelPlugin("3", "newest"));
    expect(runtime.get(ModelProviderToken).id).toBe("newest");
    expect(oldCleanups).toEqual(["candidate", "old", "v2"]);
    hmr.dispose();
    await runtime.dispose();
  });

  it("waits for an in-flight operation before swapping service bindings", async () => {
    const serviceToken = createServiceToken<{ id: string }>("hmr.operation-service");
    const initial: PluginDefinition = {
      name: "test.operation-provider", version: "1", provides: [serviceToken], apply(context) { context.provide(serviceToken, { id: "old" }); },
    };
    const runtime = await createRuntime({ plugins: [{ plugin: initial }] });
    const fiber = runtime.getFiber("test.operation-provider");
    let finish: (() => void) | undefined;
    const work = fiber?.withOperation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const replacement: PluginDefinition = {
      name: "test.operation-provider", version: "2", provides: [serviceToken], apply(context) { context.provide(serviceToken, { id: "new" }); },
    };
    const hmr = new ReloadManager(runtime);
    const reload = hmr.reload("test.operation-provider", replacement);
    const deadline = Date.now() + 1_000;
    while (fiber?.state !== "quiescing" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(fiber?.state).toBe("quiescing");
    expect(runtime.get(serviceToken).id).toBe("old");
    finish?.();
    await Promise.all([work, reload]);
    expect(runtime.get(serviceToken).id).toBe("new");
    await runtime.dispose();
  });

  it("restarts active dependents so they inject the replacement service", async () => {
    const sourceToken = createServiceToken<{ id: string }>("hmr.dependency-source");
    const resultToken = createServiceToken<string>("hmr.dependency-result");
    let starts = 0;
    let stops = 0;
    const provider = (version: string, id: string): PluginDefinition => ({
      name: "dependency.provider", version, provides: [sourceToken],
      apply(context) { context.provide(sourceToken, { id }); },
    });
    const consumer: PluginDefinition = {
      name: "dependency.consumer", version: "1", inject: [sourceToken], provides: [resultToken],
      apply(context) {
        starts++;
        context.provide(resultToken, context.get(sourceToken).id);
        context.effect(() => () => { stops++; });
      },
    };
    const runtime = await createRuntime({ plugins: [{ plugin: provider("1", "before") }, { plugin: consumer }] });
    const oldConsumerFiber = runtime.getFiber("dependency.consumer");
    expect(runtime.get(resultToken)).toBe("before");
    await new ReloadManager(runtime).reload("dependency.provider", provider("2", "after"));
    expect(runtime.get(resultToken)).toBe("after");
    expect(runtime.getFiber("dependency.consumer")).not.toBe(oldConsumerFiber);
    expect(starts).toBe(2);
    expect(stops).toBe(1);
    await runtime.dispose();
  });

  it("does not leak staged services or duplicate event handlers across failed and repeated reloads", async () => {
    const serviceToken = createServiceToken<{ version: string }>("hmr.atomic-service");
    const event = createEventToken<void>("hmr.atomic-event", "serial");
    const received: string[] = [];
    const plugin = (version: string, fail = false): PluginDefinition => ({
      name: "atomic.plugin", version, provides: [serviceToken],
      apply(context) {
        context.provide(serviceToken, { version });
        context.on(event, () => { received.push(version); });
        if (fail) throw new Error("candidate did not start");
      },
    });
    const runtime = await createRuntime({ plugins: [{ plugin: plugin("one") }] });
    const hmr = new ReloadManager(runtime, { onDiagnostic: () => {} });
    await expect(hmr.reload("atomic.plugin", plugin("broken", true))).rejects.toThrow("failed initialization");
    expect(runtime.get(serviceToken).version).toBe("one");
    await runtime.kernel.events.dispatch(event, undefined);
    expect(received).toEqual(["one"]);
    await hmr.reload("atomic.plugin", plugin("two"));
    await runtime.kernel.events.dispatch(event, undefined);
    expect(received).toEqual(["one", "two"]);
    await hmr.reload("atomic.plugin", plugin("three"));
    await runtime.kernel.events.dispatch(event, undefined);
    expect(received).toEqual(["one", "two", "three"]);
    hmr.dispose();
    await runtime.dispose();
  });
});
