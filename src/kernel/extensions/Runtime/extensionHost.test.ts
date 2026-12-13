import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken } from "@vibeharness/sdk";
import { createAgentHarness } from "../../harness.js";

test("extensions remain unloaded until enabled and register tools through their lifecycle", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-host-"));
  const root = join(directory, "extensions");
  const extensionDirectory = join(root, "sample-extension");
  await mkdir(extensionDirectory, { recursive: true });
  await writeFile(join(extensionDirectory, "plugin.json"), JSON.stringify({
    id: "sample-extension",
    name: "Sample extension",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main: "index.mjs",
  }));
  await writeFile(join(extensionDirectory, "index.mjs"), `
    globalThis.__vibeharnessExtensionLoaded = true;
    export default (api) => {
      api.registerTool({
        id: "sample.extension-tool",
        definition: {
          name: "sample_extension_tool",
          description: "A test extension tool.",
          inputSchema: { safeParse: (value) => ({ success: true, data: value }) },
        },
        program: {
          describe: () => ({ toolId: "sample.extension-tool", version: "1", capabilities: [], constraints: [] }),
          inspect: () => ({}),
          propose: async () => ({ toolId: "sample.extension-tool", baseVersion: "1", candidateVersion: "1", state: {} }),
          validate: async () => ({ valid: true, issues: [] }),
        },
        execute: async () => ({ content: "ok" }),
      });
      return () => { globalThis.__vibeharnessExtensionDisposed = true; };
    };
  `);

  const priorLoaded = Reflect.get(globalThis, "__vibeharnessExtensionLoaded");
  const priorDisposed = Reflect.get(globalThis, "__vibeharnessExtensionDisposed");
  const harness = await createAgentHarness({
    watch: false,
    extensionRoots: [{ path: root, source: "user" }],
  });
  try {
    const extensionHost = harness.extensions;
    const initial = extensionHost.list().extensions[0]!;
    expect(initial).toMatchObject({ id: "sample-extension", enabled: false, state: "disabled" });
    expect(Reflect.get(globalThis, "__vibeharnessExtensionLoaded")).toBe(priorLoaded);
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(false);

    const enabled = await extensionHost.setEnabled("sample-extension", true);
    expect(enabled).toMatchObject({ enabled: true, state: "active", tools: ["sample_extension_tool"] });
    expect(Reflect.get(globalThis, "__vibeharnessExtensionLoaded")).toBe(true);
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(true);

    const disabled = await extensionHost.setEnabled("sample-extension", false);
    expect(disabled.enabled).toBe(false);
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(false);
    expect(Reflect.get(globalThis, "__vibeharnessExtensionDisposed")).toBe(true);

    const reenabled = await extensionHost.setEnabled("sample-extension", true);
    expect(reenabled.state).toBe("active");
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(true);
  } finally {
    await harness.dispose();
    await rm(directory, { recursive: true, force: true });
    if (priorLoaded === undefined) Reflect.deleteProperty(globalThis, "__vibeharnessExtensionLoaded");
    else Reflect.set(globalThis, "__vibeharnessExtensionLoaded", priorLoaded);
    if (priorDisposed === undefined) Reflect.deleteProperty(globalThis, "__vibeharnessExtensionDisposed");
    else Reflect.set(globalThis, "__vibeharnessExtensionDisposed", priorDisposed);
  }
});
