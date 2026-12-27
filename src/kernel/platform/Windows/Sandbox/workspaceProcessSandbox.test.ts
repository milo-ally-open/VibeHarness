import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime, WorkspaceProcessSandboxToken } from "@vibeharness/sdk";
import { windowsWorkspaceProcessSandboxPlugin } from "./workspaceProcessSandbox.js";

test.skipIf(process.platform !== "win32")("Windows ACL sandbox protects host files", async () => {
  const temp = await mkdtemp(join(tmpdir(), "vh-sandbox-test-"));
  const root = join(temp, "workspace"), protectedRoot = join(root, ".private"), outside = join(temp, "outside");
  await mkdir(protectedRoot, { recursive: true });
  await writeFile(outside, "original");
  const runtime = await createRuntime({ plugins: [{ plugin: windowsWorkspaceProcessSandboxPlugin() }] });
  try {
    const quote = (path: string) => "'" + path.replaceAll("'", "''") + "'";
    const result = await runtime.get(WorkspaceProcessSandboxToken).run({
      cwd: root, workspaceRoot: root, protectedRoots: [protectedRoot],
      command: `Set-Content -LiteralPath ${quote(join(root, "allowed"))} -Value yes; Set-Content -LiteralPath ${quote(join(protectedRoot, "bad"))} -Value no -ErrorAction Continue; Set-Content -LiteralPath ${quote(outside)} -Value no -ErrorAction Continue`,
    });
    expect(await readFile(join(root, "allowed"), "utf8")).toContain("yes");
    expect(existsSync(join(protectedRoot, "bad"))).toBe(false);
    expect(await readFile(outside, "utf8")).toBe("original");
    expect(result.stderr.length).toBeGreaterThan(0);
  } finally {
    await runtime.dispose();
    await rm(temp, { recursive: true, force: true });
  }
}, 60_000);
