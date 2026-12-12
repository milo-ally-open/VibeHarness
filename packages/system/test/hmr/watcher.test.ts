import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { ModelProviderToken } from "@vibeharness/model";
import { ReloadManager } from "@vibeharness/system";
import { createRuntime } from "@vibeharness/runtime";

function moduleSource(version: string, id: string): string {
  const contractModule = resolve(process.cwd(), "packages/model/dist/index.js").replaceAll("\\", "/");
  return `import { ModelProviderToken } from ${JSON.stringify(new URL(`file:///${contractModule}`).href)};\n` +
    `const providerId: string = ${JSON.stringify(id)};\n` +
    `const provider = { id: providerId, async listModels(){ return []; }, async resolveModel(modelId: string){ return { id: modelId, displayName: modelId, provider: 'test' }; }, async *generate(){ yield { type: 'done' }; } };\n` +
    `export default { name: 'watch.model', version: ${JSON.stringify(version)}, provides: [ModelProviderToken], apply(ctx){ ctx.provide(ModelProviderToken, provider); } };\n`;
}

describe("source watcher HMR integration", () => {
  it("detects a source file change and commits the loaded candidate", async () => {
    const folder = await mkdtemp(join(tmpdir(), "vibeharness-hmr-"));
    const file = join(folder, "model.ts");
    await writeFile(file, moduleSource("1", "watch-old"), "utf8");
    const runtime = await createRuntime({ plugins: [{
      plugin: {
        name: "watch.model", version: "0", provides: [ModelProviderToken],
        apply(context) { context.provide(ModelProviderToken, {
          id: "watch-old",
          async listModels() { return []; },
          async resolveModel(modelId) { return { id: modelId, displayName: modelId, provider: "test" }; },
          async *generate() { yield { type: "done" }; },
        }); },
      },
    }] });
    const hmr = new ReloadManager(runtime, { onDiagnostic: (error) => { throw error; } });
    const watcher = hmr.watch("watch.model", { modulePath: file }, { debounceMs: 20 });
    try {
      await writeFile(file, moduleSource("2", "watch-new"), "utf8");
      const deadline = Date.now() + 5_000;
      while (runtime.get(ModelProviderToken).id !== "watch-new" && Date.now() < deadline) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
      }
      expect(runtime.get(ModelProviderToken).id).toBe("watch-new");
      expect(runtime.getFiber("watch.model")?.identity.version).toBe("2");
    } finally {
      watcher.close();
      hmr.dispose();
      await runtime.dispose();
      await rm(file, { force: true });
      await rmdir(folder);
    }
  });
});
