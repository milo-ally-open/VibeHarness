import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macOSWorkspaceSandbox } from "./workspaceProcessSandbox.js";

test.skipIf(process.platform !== "darwin")(
  "macOS sandbox limits writes to registered folders and protects host state", async () => {
    const temp = await realpath(await mkdtemp(join(tmpdir(), "vh-sandbox-test-")));
    const root = join(temp, "workspace"), other = join(temp, "other"), protectedRoot = join(root, ".private");
    try {
      await Promise.all([mkdir(protectedRoot, { recursive: true }), mkdir(other)]);
      const outside = join(temp, "outside");
      await writeFile(outside, "original");
      const sandbox = macOSWorkspaceSandbox(() => [root, other]);
      const result = await sandbox.run({
        cwd: root, workspaceRoot: root, protectedRoots: [protectedRoot],
        command: `echo one > '${join(root, "a")}'; echo two > '${join(other, "b")}'; echo bad > '${join(protectedRoot, "bad")}'; echo bad > '${outside}'`,
      });
      expect(result.exitCode).not.toBe(0);
      expect(await readFile(join(root, "a"), "utf8")).toContain("one");
      expect(await readFile(join(other, "b"), "utf8")).toContain("two");
      expect(await readFile(outside, "utf8")).toBe("original");
      expect(existsSync(join(protectedRoot, "bad"))).toBe(false);
    } finally { await rm(temp, { recursive: true, force: true }); }
  }, 30_000,
);
