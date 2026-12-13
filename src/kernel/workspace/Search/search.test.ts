import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  displaySearchPath,
  resolveSearchRoot,
  runRipgrep,
  searchIgnoreArgs,
} from "./search.js";

test("resolves only workspace paths and protects the Agent bundle", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-search-path-"));
  const workspace = join(root, "workspace");
  const protectedRoot = join(root, "agent");
  await mkdir(workspace);
  await mkdir(protectedRoot);
  await mkdir(join(workspace, "src"));
  await mkdir(join(workspace, "agent-link"));
  await writeFile(join(protectedRoot, "secret.ts"), "secret", "utf8");
  await rm(join(workspace, "agent-link"), { recursive: true });
  await symlink(protectedRoot, join(workspace, "agent-link"),
    process.platform === "win32" ? "junction" : "dir");

  try {
    expect(await resolveSearchRoot(workspace, protectedRoot, "src")).toBe("src");
    await expect(resolveSearchRoot(workspace, protectedRoot, "../agent"))
      .rejects.toThrow("escapes");
    await expect(resolveSearchRoot(workspace, protectedRoot, "agent-link"))
      .rejects.toThrow("outside the task workspace");
    await expect(resolveSearchRoot(workspace, workspace, "src"))
      .rejects.toThrow("Agent implementation files are protected");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runs bundled ripgrep with portable workspace ignores and stable path display", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-ripgrep-"));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules"));
  await mkdir(join(root, "bundle"));
  await writeFile(join(root, "src", "one.ts"), "needle\n", "utf8");
  await writeFile(join(root, "node_modules", "hidden.ts"), "needle\n", "utf8");
  await writeFile(join(root, "bundle", "agent.ts"), "protected\n", "utf8");

  try {
    const result = await runRipgrep(root, [
      "--files",
      "--no-messages",
      "--color=never",
      "--no-require-git",
      "--glob",
      "**/*.ts",
      ...searchIgnoreArgs(root, join(root, "bundle")),
      "--",
      ".",
    ], undefined);

    expect(result.code).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/).map((path) =>
      displaySearchPath(root, path))).toEqual(["src/one.ts"]);
    expect(searchIgnoreArgs(root, join(root, "bundle"))).toContain("!bundle/**");
    expect(displaySearchPath(root, join(root, "src", "one.ts"))).toBe("src/one.ts");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("stops a ripgrep process when its signal is aborted", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-ripgrep-abort-"));
  const controller = new AbortController();
  try {
    controller.abort(new DOMException("Cancelled.", "AbortError"));
    await expect(runRipgrep(root, ["--files"], controller.signal))
      .rejects.toThrow("Cancelled.");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
