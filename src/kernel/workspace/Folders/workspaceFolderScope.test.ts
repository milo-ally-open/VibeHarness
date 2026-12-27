import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceFolderRegistry, resolveFolderPathTarget } from "./workspaceFolders.js";
import { currentWorkspaceFolderId, withWorkspaceFolder } from "./workspaceFolderScope.js";

test("concurrent runs keep their selected folder and relative paths isolated", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-folder-scope-"));
  try {
    const a = join(root, "a");
    const b = join(root, "b");
    await Promise.all([mkdir(a), mkdir(b)]);
    await Promise.all([writeFile(join(a, "shared.txt"), "a"), writeFile(join(b, "shared.txt"), "b")]);
    const registry = createWorkspaceFolderRegistry([{ id: "a", path: a }, { id: "b", path: b }]);
    async function* inspect() {
      await Promise.resolve();
      const folders = registry.list();
      const target = await resolveFolderPathTarget(folders, join(root, "protected"), "shared.txt");
      yield { selected: currentWorkspaceFolderId(), first: folders[0]?.id, path: target.path };
    }
    async function collect(id: string) {
      const values = [];
      for await (const value of withWorkspaceFolder(id, inspect())) values.push(value);
      return values[0];
    }
    const [first, second] = await Promise.all([collect("a"), collect("b")]);
    expect(first).toEqual({ selected: "a", first: "a", path: join(a, "shared.txt") });
    expect(second).toEqual({ selected: "b", first: "b", path: join(b, "shared.txt") });
    expect(currentWorkspaceFolderId()).toBeUndefined();
    expect(registry.list()[0]?.id).toBe("a");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
