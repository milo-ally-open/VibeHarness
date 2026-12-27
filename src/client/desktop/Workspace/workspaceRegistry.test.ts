import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const {
  addFolderToWorkspace,
  createWorkspaceEntry,
  findWorkspace,
  legacyWorkspaceId,
  normalizeWorkspaceRegistry,
  removeFolderFromWorkspace,
  renameWorkspaceEntry,
  workspaceContainsPath,
} = require("./workspaceRegistry.cjs") as {
  normalizeWorkspaceRegistry(raw: unknown, names?: Record<string, string>): Array<{
    id: string;
    name: string;
    legacyRoot?: string;
    folders: Array<{ id: string; alias: string; path: string; readOnly: boolean }>;
  }>;
  legacyWorkspaceId(folderPath: string): string;
  findWorkspace(registry: unknown[], idOrPath: string): {
    id: string;
    name: string;
    legacyRoot?: string;
    folders: Array<{ id: string; alias: string; path: string; readOnly: boolean }>;
  } | undefined;
  createWorkspaceEntry(registry: unknown[], input: { name?: string; folders: Array<{ path: string; readOnly?: boolean }> }): {
    id: string;
    name: string;
    folders: Array<{ id: string; alias: string; path: string; readOnly: boolean }>;
  };
  addFolderToWorkspace(registry: unknown[], workspaceId: string, folder: string | { path: string; readOnly?: boolean }): {
    workspace: { id: string; name: string; folders: Array<{ id: string; alias: string; path: string; readOnly: boolean }> };
    registry: unknown[];
  };
  removeFolderFromWorkspace(registry: unknown[], workspaceId: string, folderIdOrPath: string): {
    workspace: { id: string; name: string; folders: Array<{ id: string; alias: string; path: string; readOnly: boolean }> };
    registry: unknown[];
  };
  renameWorkspaceEntry(registry: unknown[], workspaceId: string, name: string): {
    workspace: { id: string; name: string };
    registry: unknown[];
  };
  workspaceContainsPath(workspace: unknown, candidatePath: string): boolean;
};

describe("workspaceRegistry", () => {
  test("migrates legacy string paths while preserving legacy IDs and equal folder mutations", () => {
    const firstDir = path.resolve("E:/projects/frontend");
    const secondDir = path.resolve("E:/projects/backend");
    const dupNameDir = path.resolve("E:/other/frontend");

    let registry = normalizeWorkspaceRegistry([firstDir], { [firstDir]: "My App" });
    expect(registry).toHaveLength(1);
    const migrated = registry[0]!;
    expect(migrated.id).toBe(legacyWorkspaceId(firstDir));
    expect(migrated.name).toBe("My App");
    expect(migrated.legacyRoot).toBe(firstDir);
    expect(migrated.folders).toEqual([
      expect.objectContaining({ alias: "frontend", path: firstDir }),
    ]);

    expect(findWorkspace(registry, firstDir)?.id).toBe(migrated.id);

    const addedSecond = addFolderToWorkspace(registry, migrated.id, secondDir);
    registry = addedSecond.registry as typeof registry;
    expect(addedSecond.workspace.folders.map((folder) => folder.alias)).toEqual(["frontend", "backend"]);

    const addedDup = addFolderToWorkspace(registry, migrated.id, dupNameDir);
    registry = addedDup.registry as typeof registry;
    expect(addedDup.workspace.folders.map((folder) => folder.alias)).toEqual(["frontend", "backend", "frontend-2"]);


    // Removing the original first folder leaves the workspace ID and remaining folders intact.
    const removedFirst = removeFolderFromWorkspace(registry, migrated.id, firstDir);
    registry = removedFirst.registry as typeof registry;
    expect(removedFirst.workspace.id).toBe(migrated.id);
    expect(removedFirst.workspace.folders.map((folder) => folder.path)).toEqual([secondDir, dupNameDir]);
    expect(workspaceContainsPath(removedFirst.workspace, path.join(secondDir, "src/index.ts"))).toBe(true);
    expect(workspaceContainsPath(removedFirst.workspace, path.join(firstDir, "src/index.ts"))).toBe(false);

    const renamed = renameWorkspaceEntry(registry, migrated.id, "Fullstack Stack");
    expect(renamed.workspace.name).toBe("Fullstack Stack");
  });

  test("creates multi-folder workspaces and prevents removing the last folder", () => {
    const dirA = path.resolve("E:/projects/service-a");
    const dirB = path.resolve("E:/projects/service-b");
    const entry = createWorkspaceEntry([], {
      name: "Microservices",
      folders: [{ path: dirA }, { path: dirB }],
    });
    expect(entry.folders.map((folder) => folder.alias)).toEqual(["service-a", "service-b"]);

    const oneLeft = removeFolderFromWorkspace([entry], entry.id, entry.folders[0]!.id);
    expect(oneLeft.workspace.folders).toHaveLength(1);
    expect(() => removeFolderFromWorkspace(oneLeft.registry, entry.id, entry.folders[1]!.id)).toThrow(
      "at least one folder",
    );
  });
});
