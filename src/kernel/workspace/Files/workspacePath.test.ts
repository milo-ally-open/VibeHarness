import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWorkspacePath } from "./workspacePath.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("resolves workspace aliases while protecting canonical roots and rejecting escapes", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-path-alias-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  const alias = join(root, "alias");
  const outside = join(root, "outside");
  await mkdir(join(workspace, "protected"), { recursive: true });
  await mkdir(outside);
  await writeFile(join(workspace, "file.txt"), "workspace");
  await writeFile(join(workspace, "protected", "secret.txt"), "protected");
  await writeFile(join(outside, "secret.txt"), "outside");
  await symlink(workspace, alias, "junction");
  await symlink(outside, join(workspace, "escape"), "junction");

  const protectedAlias = join(alias, "protected");
  expect((await resolveWorkspacePath(alias, protectedAlias, "file.txt")).path)
    .toBe(await realpath(join(workspace, "file.txt")));
  expect((await resolveWorkspacePath(alias, protectedAlias, "new/file.txt", { allowMissing: true })).path)
    .toBe(join(await realpath(workspace), "new", "file.txt"));
  await expect(resolveWorkspacePath(alias, protectedAlias, "protected/secret.txt"))
    .rejects.toThrow("protected");
  await expect(resolveWorkspacePath(alias, protectedAlias, "escape/secret.txt"))
    .rejects.toThrow("escapes");
});
