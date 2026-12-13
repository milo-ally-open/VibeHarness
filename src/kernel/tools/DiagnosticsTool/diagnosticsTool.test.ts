import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
  createRuntime,
  createToolCatalog,
  defineTool,
} from "@vibeharness/sdk";
import { SurfaceScopedToolCatalog } from "@vibeharness/runtime";
import { z } from "zod";
import { diagnostics } from "./diagnosticsTool.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        .catch(() => undefined),
    ),
  );
});

test("diagnostics tool reads workspace LSP config and returns grouped diagnostics", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-lsp-tool-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  const protectedRoot = join(root, "bundle");
  await mkdir(join(workspace, ".meowcode"), { recursive: true });
  await mkdir(protectedRoot);
  const fakeLsp = fileURLToPath(
    new URL("../../lsp/Runtime/fixtures/fake-lsp.mjs", import.meta.url),
  );
  await writeFile(join(workspace, "source.fake"), "BAD\n", "utf8");
  await writeFile(join(workspace, ".meowcode", "lsp.json"), JSON.stringify({
    servers: {
      fake: {
        command: process.execPath,
        args: [fakeLsp],
        extensions: ["fake"],
        languageId: "plaintext",
      },
    },
  }), "utf8");

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "diagnostics-test.catalog", version: "1" }) },
      { plugin: diagnostics, config: { workspaceRoot: workspace, protectedRoot } },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    catalog.register(defineTool({
      definition: {
        name: "write",
        description: "Write a test file.",
        inputSchema: z.object({ path: z.string() }),
      },
      execute: async ({ path }) => {
        await writeFile(join(workspace, path), "BAD\n", "utf8");
        return {
          content: `Wrote workspace file ${path}.`,
          fileChanges: [{ path, operation: "write_file" }],
        };
      },
    }));

    const taskTools = new SurfaceScopedToolCatalog(
      catalog,
      "task",
      undefined,
      undefined,
      undefined,
      runtime.get(ToolExecutionMiddlewareRegistryToken),
    );
    const writeResult = await taskTools.execute(
      "write",
      { path: "source.fake" },
      { runId: "diagnostics-write-test", sessionId: "diagnostics-test" },
    );
    expect(writeResult.content).toContain("Wrote workspace file source.fake.");
    expect(writeResult.content).toContain("--- lsp diagnostics: 1 error");
    expect(writeResult.content).toContain("source.fake(1,1): error FAKE1: fake semantic error");

    const result = await runtime.get(ToolCatalogToken).execute(
      "diagnostics",
      { path: "source.fake" },
      { runId: "diagnostics-test", sessionId: "diagnostics-test" },
    );
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("1 error");
    expect(result.content).toContain("source.fake(1,1): error FAKE1: fake semantic error");

    const protectedResult = await runtime.get(ToolCatalogToken).execute(
      "diagnostics",
      { path: join(protectedRoot, "secret.ts") },
      { runId: "diagnostics-test", sessionId: "diagnostics-test" },
    );
    expect(protectedResult.isError).toBe(true);
    expect(protectedResult.content).toContain("workspace-relative");
  } finally {
    await runtime.dispose();
  }
});
