import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BeforeToolCallHookRegistryToken,
  SessionStoreToken,
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
} from "@vibeharness/sdk";
import { createAgentHarness } from "../../harness.js";
import { loadSkillIndex } from "../../context/Skills/skills.js";
import { readMcpConfig } from "../../mcp/mcpConfig.js";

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
    permissions: ["tools", "tool-hooks", "commands", "storage", "lifecycle-hooks"],
    main: "index.mjs",
  }));
  await writeFile(join(extensionDirectory, "index.mjs"), `
    globalThis.__vibeharnessExtensionLoaded = true;
    export default async (api) => {
      const activationCount = (await api.storage.get("activationCount") || 0) + 1;
      await api.storage.set("activationCount", activationCount);
      api.beforeToolCall(({ tool }) => tool === "read"
        ? { block: true, reason: "Blocked by extension." }
        : undefined);
      api.afterToolCall((call, result) => call.tool === "sample_extension_tool"
        ? { ...result, content: result.content + " after extension" }
        : result);
      api.on("turn_end", (event) => {
        globalThis.__vibeharnessTurnEndEvents = [
          ...(globalThis.__vibeharnessTurnEndEvents || []),
          event,
        ];
      });
      api.on("turn_start", (event) => {
        globalThis.__vibeharnessTurnStartEvents = [
          ...(globalThis.__vibeharnessTurnStartEvents || []),
          event,
        ];
      });
      api.registerCommand({
        name: "sample-greet",
        description: "Create a greeting prompt.",
        run: async (argumentsText) => "Greet the user: " + argumentsText
          + "; activation " + await api.storage.get("activationCount"),
      });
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
  const priorTurnEndEvents = Reflect.get(globalThis, "__vibeharnessTurnEndEvents");
  const priorTurnStartEvents = Reflect.get(globalThis, "__vibeharnessTurnStartEvents");
  const harness = await createAgentHarness({
    watch: false,
    extensionStorageRoot: join(directory, "extension-data"),
    sessionDirectory: join(directory, "sessions"),
    extensionRoots: [{ path: root, source: "user" }],
  });
  try {
    const extensionHost = harness.extensions;
    const middlewareRegistry = harness.runtime.get(ToolExecutionMiddlewareRegistryToken);
    const initialMiddlewareCount = middlewareRegistry.list().length;
    const initial = extensionHost.list().extensions[0]!;
    expect(initial).toMatchObject({ id: "sample-extension", enabled: false, state: "disabled" });
    expect(Reflect.get(globalThis, "__vibeharnessExtensionLoaded")).toBe(priorLoaded);
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(false);

    const enabled = await extensionHost.setEnabled("sample-extension", true);
    expect(enabled).toMatchObject({
      enabled: true,
      state: "active",
      tools: ["sample_extension_tool"],
      hooks: ["beforeToolCall", "afterToolCall", "turn_end", "turn_start"],
      commands: ["sample-greet"],
    });
    expect(extensionHost.listCommands()).toEqual([{
      name: "sample-greet",
      description: "Create a greeting prompt.",
      source: "plugin:sample-extension",
    }]);
    await expect(extensionHost.resolveCommand("/sample-greet Ada"))
      .resolves.toBe("Greet the user: Ada; activation 1");
    await expect(extensionHost.resolveCommand("/unknown Ada")).resolves.toBeNull();
    const hookRegistry = harness.runtime.get(BeforeToolCallHookRegistryToken);
    expect(hookRegistry.list()).toHaveLength(1);
    expect(hookRegistry.list()[0]!({
      tool: "read",
      arguments: {},
      context: { runId: "run", sessionId: "session" },
      surface: "task",
    })).toEqual({ block: true, reason: "Blocked by extension." });
    expect(middlewareRegistry.list()).toHaveLength(initialMiddlewareCount + 1);
    const call = {
      tool: "sample_extension_tool",
      arguments: {},
      context: { runId: "run", sessionId: "session" },
      surface: "task" as const,
    };
    let execute = async () => ({ content: "original" });
    for (const middleware of [...middlewareRegistry.list()].reverse()) {
      const next = execute;
      execute = () => middleware(call, next);
    }
    await expect(execute()).resolves.toEqual({ content: "original after extension" });
    expect(Reflect.get(globalThis, "__vibeharnessExtensionLoaded")).toBe(true);
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(true);

    const abortedRun = new AbortController();
    abortedRun.abort(new DOMException("Cancelled for lifecycle test.", "AbortError"));
    for await (const _event of harness.runtime.run({
      sessionId: "extension-turn-end-session",
      message: "This run is cancelled before model execution.",
      runId: "extension-turn-end-run",
      signal: abortedRun.signal,
    })) { /* Drain the run so the lifecycle hook completes. */ }
    expect((await harness.runtime.get(SessionStoreToken).getOrCreate("extension-turn-end-session")).messages)
      .toEqual([]);
    expect(Reflect.get(globalThis, "__vibeharnessTurnStartEvents")).toEqual([{
      hook: "turn_start",
      sessionId: "extension-turn-end-session",
      turnId: "extension-turn-end-run",
      text: "This run is cancelled before model execution.",
    }]);
    expect(Reflect.get(globalThis, "__vibeharnessTurnEndEvents")).toEqual([{
      hook: "turn_end",
      sessionId: "extension-turn-end-session",
      turnId: "extension-turn-end-run",
      status: "aborted",
      error: "Cancelled for lifecycle test.",
    }]);

    const disabled = await extensionHost.setEnabled("sample-extension", false);
    expect(disabled.enabled).toBe(false);
    expect(extensionHost.listCommands()).toEqual([]);
    await expect(extensionHost.resolveCommand("/sample-greet Ada")).resolves.toBeNull();
    expect(hookRegistry.list()).toHaveLength(0);
    expect(middlewareRegistry.list()).toHaveLength(initialMiddlewareCount);
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(false);
    expect(Reflect.get(globalThis, "__vibeharnessExtensionDisposed")).toBe(true);

    const cancelledAfterDisable = new AbortController();
    cancelledAfterDisable.abort(new DOMException("Cancelled.", "AbortError"));
    for await (const _event of harness.runtime.run({
      sessionId: "extension-turn-end-disabled-session",
      message: "This hook should already be disposed.",
      signal: cancelledAfterDisable.signal,
    })) { /* Drain the run. */ }
    expect(Reflect.get(globalThis, "__vibeharnessTurnEndEvents")).toHaveLength(1);
    expect(Reflect.get(globalThis, "__vibeharnessTurnStartEvents")).toHaveLength(1);

    const reenabled = await extensionHost.setEnabled("sample-extension", true);
    expect(reenabled.state).toBe("active");
    expect(extensionHost.listCommands()).toHaveLength(1);
    await expect(extensionHost.resolveCommand("/sample-greet Ada"))
      .resolves.toBe("Greet the user: Ada; activation 2");
    expect(harness.runtime.get(ToolCatalogToken).list("task")
      .some((tool) => tool.definition.name === "sample_extension_tool")).toBe(true);
  } finally {
    await harness.dispose();
    await rm(directory, { recursive: true, force: true });
    if (priorLoaded === undefined) Reflect.deleteProperty(globalThis, "__vibeharnessExtensionLoaded");
    else Reflect.set(globalThis, "__vibeharnessExtensionLoaded", priorLoaded);
    if (priorDisposed === undefined) Reflect.deleteProperty(globalThis, "__vibeharnessExtensionDisposed");
    else Reflect.set(globalThis, "__vibeharnessExtensionDisposed", priorDisposed);
    if (priorTurnEndEvents === undefined) Reflect.deleteProperty(globalThis, "__vibeharnessTurnEndEvents");
    else Reflect.set(globalThis, "__vibeharnessTurnEndEvents", priorTurnEndEvents);
    if (priorTurnStartEvents === undefined) Reflect.deleteProperty(globalThis, "__vibeharnessTurnStartEvents");
    else Reflect.set(globalThis, "__vibeharnessTurnStartEvents", priorTurnStartEvents);
  }
});

test("extensions cannot use persistent storage without declaring the storage permission", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-storage-permission-"));
  const root = join(directory, "extensions");
  const extensionDirectory = join(root, "storage-extension");
  await mkdir(extensionDirectory, { recursive: true });
  await writeFile(join(extensionDirectory, "plugin.json"), JSON.stringify({
    id: "storage-extension",
    name: "Storage extension",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main: "index.mjs",
  }));
  await writeFile(join(extensionDirectory, "index.mjs"), `
    export default async (api) => {
      await api.storage.set("secret", "denied");
    };
  `);
  const harness = await createAgentHarness({
    watch: false,
    extensionRoots: [{ path: root, source: "user" }],
    extensionStorageRoot: join(directory, "extension-data"),
  });
  try {
    const result = await harness.extensions.setEnabled("storage-extension", true);
    expect(result).toMatchObject({ enabled: false, state: "failed" });
    expect(result.error).toContain("failed during activation");
    expect(harness.extensions.list().extensions[0]?.tools).toEqual([]);
  } finally {
    await harness.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("extensions cannot register slash commands without the commands permission", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-command-permission-"));
  const root = join(directory, "extensions");
  const extensionDirectory = join(root, "command-extension");
  await mkdir(extensionDirectory, { recursive: true });
  await writeFile(join(extensionDirectory, "plugin.json"), JSON.stringify({
    id: "command-extension",
    name: "Command extension",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main: "index.mjs",
  }));
  await writeFile(join(extensionDirectory, "index.mjs"), `
    export default (api) => {
      api.registerCommand({ name: "blocked", run: () => "must not run" });
    };
  `);
  const harness = await createAgentHarness({
    watch: false,
    extensionRoots: [{ path: root, source: "user" }],
  });
  try {
    const result = await harness.extensions.setEnabled("command-extension", true);
    expect(result).toMatchObject({ enabled: false, state: "failed" });
    expect(result.error).toContain("failed during activation");
    expect(harness.extensions.listCommands()).toEqual([]);
  } finally {
    await harness.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("enabled extensions persist across restarts and expose bundled skills, assets, and companion MCP", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-extension-unified-"));
  const workspace = join(directory, "workspace");
  const root = join(directory, "extensions");
  const statePath = join(directory, "extensions-state.json");
  const extensionDirectory = join(root, "unified-plugin");
  await mkdir(join(extensionDirectory, "scripts"), { recursive: true });
  await mkdir(join(extensionDirectory, "references"), { recursive: true });
  await mkdir(workspace, { recursive: true });
  await writeFile(join(extensionDirectory, "plugin.json"), JSON.stringify({
    id: "unified-plugin",
    name: "Unified Plugin",
    version: "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main: "index.mjs",
  }));
  await writeFile(join(extensionDirectory, "index.mjs"), `
    export default (api) => {
      api.registerTool({
        id: "unified.ping",
        definition: {
          name: "unified_ping",
          description: "Ping from unified plugin",
          inputSchema: { safeParse: (v) => ({ success: true, data: v }) },
        },
        program: {
          describe: () => ({ toolId: "unified.ping", version: "1", capabilities: [], constraints: [] }),
          inspect: () => ({}),
          propose: async () => ({ toolId: "unified.ping", baseVersion: "1", candidateVersion: "1", state: {} }),
          validate: async () => ({ valid: true, issues: [] }),
        },
        execute: async () => ({ content: "pong" }),
      });
    };
  `);
  await writeFile(join(extensionDirectory, "SKILL.md"), [
    "---",
    "name: unified-plugin",
    "description: Unified plugin skill with scripts and references.",
    "---",
    "# Unified Plugin Skill",
  ].join("\n"));
  await writeFile(join(extensionDirectory, "mcp.json"), JSON.stringify({
    mcpServers: {
      companion: { command: "bun", args: ["--version"] },
    },
  }));

  const first = await createAgentHarness({
    watch: false,
    extensionRoots: [{ path: root, source: "user" }],
    extensionStatePath: statePath,
  });
  try {
    expect(first.extensions.activePluginPaths()).toEqual([]);
    await first.extensions.setEnabled("unified-plugin", true);
    expect(first.extensions.activePluginPaths()).toHaveLength(1);
    const index = await loadSkillIndex(workspace, directory, undefined, first.extensions.activePluginPaths());
    expect(index.text).toContain("unified-plugin");
    expect(index.text).toContain("[scripts/, references/]");
    const mcp = await readMcpConfig({
      homeDirectory: directory,
      workspaceRoot: workspace,
      pluginRoots: first.extensions.activePluginPaths(),
    });
    expect(mcp.servers.companion).toBeDefined();
  } finally {
    await first.dispose();
  }

  const second = await createAgentHarness({
    watch: false,
    extensionRoots: [{ path: root, source: "user" }],
    extensionStatePath: statePath,
  });
  try {
    expect(second.extensions.list().extensions).toContainEqual(expect.objectContaining({
      id: "unified-plugin",
      enabled: true,
      state: "active",
    }));
    expect(second.runtime.get(ToolCatalogToken).list("task").some((tool) => tool.definition.name === "unified_ping")).toBe(true);
  } finally {
    await second.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
