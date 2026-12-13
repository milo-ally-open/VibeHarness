import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken, createRuntime, createToolCatalog } from "@vibeharness/sdk";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { listDirectory } from "./listDirectoryTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startRuntime() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-list-dir-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "agent");
  await mkdir(workspaceRoot);
  await mkdir(protectedRoot);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "list-dir-test.catalog", version: "1" }) },
      { plugin: listDirectory, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { runtime, workspaceRoot, protectedRoot };
}

test("lists entries in stable order and hides generated directories", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  await mkdir(join(workspaceRoot, "src"));
  await mkdir(join(workspaceRoot, "node_modules"));
  await writeFile(join(workspaceRoot, "README.md"), "content", "utf8");
  await writeFile(join(workspaceRoot, "dist"), "generated", "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("list_dir", {}, {
      sessionId: "list-dir-session",
      runId: "list-dir-run",
    });

    expect(result.isError).not.toBe(true);
    expect(result.content).toBe("file README.md\ndir src");
    expect(result.content).not.toContain("dist");
    expect(result.content).not.toContain("node_modules");
  } finally {
    await runtime.dispose();
  }
});

test("rejects workspace escapes and protected Agent directories", async () => {
  const { runtime, workspaceRoot, protectedRoot } = await startRuntime();
  await writeFile(join(protectedRoot, "react.ts"), "protected", "utf8");
  await symlink(
    protectedRoot,
    join(workspaceRoot, "agent"),
    process.platform === "win32" ? "junction" : "dir",
  );

  try {
    const escaped = await runtime.get(ToolCatalogToken).execute("list_dir", {
      path: "../agent",
    }, { sessionId: "list-dir-session", runId: "list-dir-escape" });
    const protectedPath = await runtime.get(ToolCatalogToken).execute("list_dir", {
      path: "agent",
    }, { sessionId: "list-dir-session", runId: "list-dir-protected" });

    expect(escaped.isError).toBe(true);
    expect(escaped.content).toContain("stay inside");
    expect(protectedPath.isError).toBe(true);
    expect(protectedPath.content).toContain("Resolved path escapes the task workspace.");
  } finally {
    await runtime.dispose();
  }
});

test("bounds very large directory listings", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  await Promise.all(Array.from({ length: 1_200 }, (_, index) =>
    writeFile(join(workspaceRoot, `file-${index}.txt`), "", "utf8")));

  try {
    const result = await runtime.get(ToolCatalogToken).execute("list_dir", {}, {
      sessionId: "list-dir-session",
      runId: "list-dir-large",
    });

    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("more entries omitted");
    expect(result.content.split("\n").length).toBeLessThan(1_000);
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool changes the validated entry ceiling used by list_dir", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  await writeFile(join(workspaceRoot, "a.txt"), "", "utf8");
  await writeFile(join(workspaceRoot, "b.txt"), "", "utf8");

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "list_dir",
      change: { operation: "set_entry_limit", value: 1 },
    }, { sessionId: "list-dir-session", runId: "list-dir-enhance" }, "meta");
    const result = await catalog.execute("list_dir", {}, {
      sessionId: "list-dir-session",
      runId: "list-dir-after-enhance",
    });

    expect(enhanced.isError).not.toBe(true);
    expect(result.content).toContain("file a.txt");
    expect(result.content).toContain("more entries omitted");

    const specResult = await catalog.execute("spec", { tool: "list_dir" }, {
      sessionId: "list-dir-session",
      runId: "list-dir-spec",
    }, "meta");
    expect(JSON.parse(specResult.content)).toMatchObject({
      programmable: true,
      state: { maxEntries: 1 },
    });
  } finally {
    await runtime.dispose();
  }
});
