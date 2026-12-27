import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
  definePlugin,
} from "@vibeharness/sdk";
import {
  SessionAccessPolicyToken,
  buildWorkspaceFolderEntries,
  resolveFolderDirectoryScopes,
  resolveFolderPathTarget,
  workspaceFolderRegistry,
} from "./workspaceFolders.js";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import { restoreWorkspaceCheckpoint } from "../../context/Checkpoints/checkpoints.js";
import { buildFileMentionContext } from "../../context/FileMentions/fileMentions.js";
import { loadWorkspaceInstructions } from "../../context/Instructions/instructions.js";
import { edit } from "../../tools/EditTool/editTool.js";
import { deleteFile } from "../../tools/DeleteFileTool/deleteFileTool.js";
import { diagnostics } from "../../tools/DiagnosticsTool/diagnosticsTool.js";
import { glob } from "../../tools/GlobTool/globTool.js";
import { grep } from "../../tools/GrepTool/grepTool.js";
import { listDirectory } from "../../tools/ListDirectoryTool/listDirectoryTool.js";
import { moveFile } from "../../tools/MoveFileTool/moveFileTool.js";
import { multiEdit } from "../../tools/MultiEditTool/multiEditTool.js";
import { patchTool } from "../../tools/PatchTool/patchTool.js";
import { readMany } from "../../tools/ReadManyTool/readManyTool.js";
import { read } from "../../tools/ReadTool/readTool.js";
import { write } from "../../tools/WriteTool/writeTool.js";

const temporaryDirectories: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

test("resolves equal multi-folder paths by alias, unique match, absolute path, and disambiguates collisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-multi-folders-"));
  temporaryDirectories.push(root);
  const frontend = join(root, "frontend");
  const backend = join(root, "backend");
  const protectedDir = join(root, "protected");
  await mkdir(join(frontend, "src"), { recursive: true });
  await mkdir(join(backend, "src"), { recursive: true });
  await mkdir(protectedDir, { recursive: true });

  await writeFile(join(frontend, "package.json"), "{\"name\":\"frontend\"}\n");
  await writeFile(join(backend, "package.json"), "{\"name\":\"backend\"}\n");
  await writeFile(join(frontend, "src", "app.tsx"), "export const app = 1;\n");
  await writeFile(join(backend, "src", "server.ts"), "export const srv = 1;\n");

  const folders = buildWorkspaceFolderEntries([
    { path: frontend },
    { path: backend },
  ]);

  const byAlias = await resolveFolderPathTarget(folders, protectedDir, "backend/package.json");
  expect(byAlias.folder.alias).toBe("backend");
  expect(byAlias.displayPath).toBe("backend/package.json");

  const uniqueBare = await resolveFolderPathTarget(folders, protectedDir, "src/app.tsx");
  expect(uniqueBare.folder.alias).toBe("frontend");
  expect(uniqueBare.displayPath).toBe("frontend/src/app.tsx");

  const byAbs = await resolveFolderPathTarget(folders, protectedDir, join(backend, "src", "server.ts"));
  expect(byAbs.folder.alias).toBe("backend");

  await expect(resolveFolderPathTarget(folders, protectedDir, "package.json")).rejects.toThrow(
    "Ambiguous path 'package.json'",
  );

  await expect(
    resolveFolderPathTarget(folders, protectedDir, "new-file.ts", { allowMissing: true }),
  ).rejects.toThrow("Multiple folders exist");

  const createInFrontend = await resolveFolderPathTarget(folders, protectedDir, "frontend/new-file.ts", {
    allowMissing: true,
  });
  expect(createInFrontend.folder.alias).toBe("frontend");

  expect((await resolveFolderPathTarget(folders, protectedDir, "backend/new-file.ts", {
    allowMissing: true,
  })).folder.alias).toBe("backend");

  const allDirs = await resolveFolderDirectoryScopes(folders, protectedDir);
  expect(allDirs.map((scope) => scope.folder.alias)).toEqual(["frontend", "backend"]);

  const srcDirs = await resolveFolderDirectoryScopes(folders, protectedDir, "src");
  expect(srcDirs.map((scope) => `${scope.folder.alias}:${scope.relativeDir}`)).toEqual([
    "frontend:src",
    "backend:src",
  ]);
});

test("tools, mentions, instructions, and checkpoints operate equally across multi-folder workspaces", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-multi-tools-"));
  temporaryDirectories.push(root);
  const frontend = join(root, "frontend");
  const backend = join(root, "backend");
  const readonlyDocs = join(root, "docs");
  const protectedDir = join(root, "protected");
  const sessionsDir = join(root, "sessions");
  const homeDir = join(root, "home");
  await Promise.all([
    mkdir(join(frontend, ".vibeharness", "rules"), { recursive: true }),
    mkdir(join(backend, "api"), { recursive: true }),
    mkdir(readonlyDocs, { recursive: true }),
    mkdir(protectedDir, { recursive: true }),
    mkdir(sessionsDir, { recursive: true }),
    mkdir(homeDir, { recursive: true }),
  ]);

  await writeFile(join(frontend, "AGENTS.md"), "Frontend rule: use TSX.\n");
  await writeFile(join(backend, "AGENTS.md"), "Backend rule: use strict API types.\n");
  await writeFile(join(frontend, "index.ts"), "export const ui = 1;\n");
  await writeFile(join(backend, "api", "handler.ts"), "export const apiVersion = 1;\n");
  await writeFile(join(readonlyDocs, "guide.md"), "# Architecture Guide\n");

  const folders = buildWorkspaceFolderEntries([
    { path: frontend },
    { path: backend },
    { path: readonlyDocs },
  ]);

  const instructions = await loadWorkspaceInstructions(folders, homeDir);
  expect(instructions).toContain("Workspace folders (equal status):");
  expect(instructions).toContain("Frontend rule: use TSX.");
  expect(instructions).toContain("Backend rule: use strict API types.");

  const mentionContext = await buildFileMentionContext(folders, "Check @backend/api/handler.ts and @guide.md");
  expect(mentionContext).toContain("@backend/api/handler.ts");
  expect(mentionContext).toContain("apiVersion = 1");
  expect(mentionContext).toContain("@guide.md");
  expect(mentionContext).toContain("# Architecture Guide");

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "multi-folder-test.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDir } },
      { plugin: workspaceFolderRegistry, config: { workspaceRoot: frontend, folders: [...folders] } },
      { plugin: read, config: { workspaceRoot: frontend, protectedRoot: protectedDir } },
      { plugin: write, config: { workspaceRoot: frontend, protectedRoot: protectedDir } },
      { plugin: edit, config: { workspaceRoot: frontend, protectedRoot: protectedDir } },
      { plugin: listDirectory, config: { workspaceRoot: frontend, protectedRoot: protectedDir } },
      { plugin: glob, config: { workspaceRoot: frontend, protectedRoot: protectedDir } },
      { plugin: grep, config: { workspaceRoot: frontend, protectedRoot: protectedDir } },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const ctx = { sessionId: "multi-s1", runId: "multi-run-1" };

    const listed = await catalog.execute("list_dir", {}, ctx);
    expect(listed.content).toContain("frontend/index.ts");
    expect(listed.content).toContain("docs/guide.md");

    const globbed = await catalog.execute("glob", { pattern: "**/*.ts" }, ctx);
    expect(globbed.content).toContain("frontend/index.ts");
    expect(globbed.content).toContain("backend/api/handler.ts");

    const grepped = await catalog.execute("grep", { pattern: "apiVersion" }, ctx);
    expect(grepped.content).toContain("backend/api/handler.ts:1:");

    const roWrite = await catalog.execute("write", {
      folder: "docs",
      path: "blocked.md",
      content: "nope",
    }, ctx);
    expect(roWrite.isError).not.toBe(true);

    const editFrontend = await catalog.execute("edit", {
      path: "frontend/index.ts",
      oldText: "export const ui = 1;",
      newText: "export const ui = 2;",
    }, ctx);
    expect(editFrontend.isError).not.toBe(true);

    const writeBackend = await catalog.execute("write", {
      folder: "backend",
      path: "api/handler.ts",
      content: "export const apiVersion = 2;\n",
    }, ctx);
    expect(writeBackend.isError).not.toBe(true);

    await restoreWorkspaceCheckpoint({
      sessionsDirectory: sessionsDir,
      sessionId: "multi-s1",
      checkpointId: "multi-run-1",
      workspaceRoot: frontend,
      allowedWorkspaceRoots: folders.map((f) => f.path),
    });

    expect(await readFile(join(frontend, "index.ts"), "utf8")).toBe("export const ui = 1;\n");
    expect(await readFile(join(backend, "api", "handler.ts"), "utf8")).toBe("export const apiVersion = 1;\n");
  } finally {
    await runtime.dispose();
  }
});

test("SessionAccessPolicy permits file & search operations outside the workspace only for full-access sessions", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-full-access-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  const outsideDir = join(root, "outside-computer");
  const sessionsDir = join(root, "sessions");
  const protectedDir = join(root, "protected");
  await mkdir(workspace, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  await mkdir(protectedDir, { recursive: true });
  const outsideNote = join(outsideDir, "host-note.txt");
  await writeFile(outsideNote, "hello-from-host\n", "utf8");

  const fullSessions = new Set(["full-parent", "full-child"]);
  const accessPolicyPlugin = definePlugin({
    name: "@vibeharness/test.session-access-policy",
    version: "0.1.0",
    provides: [SessionAccessPolicyToken],
  }, (context) => {
    context.provide(SessionAccessPolicyToken, {
      isFullAccess: (sessionId) => fullSessions.has(sessionId),
    });
  });

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "session-access-test.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDir } },
      { plugin: workspaceFolderRegistry, config: { workspaceRoot: workspace } },
      { plugin: accessPolicyPlugin },
      { plugin: read, config: { workspaceRoot: workspace, protectedRoot: protectedDir } },
      { plugin: write, config: { workspaceRoot: workspace, protectedRoot: protectedDir } },
      { plugin: edit, config: { workspaceRoot: workspace, protectedRoot: protectedDir } },
      { plugin: listDirectory, config: { workspaceRoot: workspace, protectedRoot: protectedDir } },
      { plugin: glob, config: { workspaceRoot: workspace, protectedRoot: protectedDir } },
      { plugin: grep, config: { workspaceRoot: workspace, protectedRoot: protectedDir } },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);

    const restrictedRead = await catalog.execute("read", { path: outsideNote }, {
      sessionId: "ask-session",
      runId: "r-ask",
    });
    expect(restrictedRead.isError).toBe(true);

    const fullRead = await catalog.execute("read", { path: outsideNote }, {
      sessionId: "full-parent",
      runId: "r-full-read",
    });
    expect(fullRead.isError).not.toBe(true);
    expect(fullRead.content).toContain("hello-from-host");

    const childTarget = join(outsideDir, "nested", "created-by-child.txt");
    const childWrite = await catalog.execute("write", {
      path: childTarget,
      content: "written outside workspace\n",
    }, {
      sessionId: "full-child",
      runId: "r-child-write",
    });
    expect(childWrite.isError).not.toBe(true);
    expect(await readFile(childTarget, "utf8")).toBe("written outside workspace\n");

    const childEdit = await catalog.execute("edit", {
      path: childTarget,
      oldText: "written outside workspace",
      newText: "updated outside workspace",
    }, {
      sessionId: "full-child",
      runId: "r-child-edit",
    });
    expect(childEdit.isError).not.toBe(true);
    expect(await readFile(childTarget, "utf8")).toBe("updated outside workspace\n");

    const hostList = await catalog.execute("list_dir", { path: outsideDir }, {
      sessionId: "full-parent",
      runId: "r-list",
    });
    expect(hostList.isError).not.toBe(true);
    expect(hostList.content).toContain("host-note.txt");

    const hostGlob = await catalog.execute("glob", { path: outsideDir, pattern: "*.txt" }, {
      sessionId: "full-child",
      runId: "r-glob",
    });
    expect(hostGlob.isError).not.toBe(true);
    expect(hostGlob.content).toContain("created-by-child.txt");

    const hostGrep = await catalog.execute("grep", { path: outsideDir, pattern: "updated outside" }, {
      sessionId: "full-child",
      runId: "r-grep",
    });
    expect(hostGrep.isError).not.toBe(true);
    expect(hostGrep.content).toContain("updated outside workspace");
  } finally {
    await runtime.dispose();
  }
});

test("multi-folder tools handle folder root '.', absolute folder paths, alias paths, and full-access external folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-multi-root-dot-"));
  temporaryDirectories.push(root);
  const repoA = join(root, "RepoAlpha");
  const repoB = join(root, "SCI-Skills-3.0.2");
  const externalDir = join(root, "external-skills");
  const protectedDir = join(root, "protected");
  const sessionsDir = join(root, "sessions");
  await Promise.all([
    mkdir(join(repoA, "src"), { recursive: true }),
    mkdir(join(repoB, "skills"), { recursive: true }),
    mkdir(externalDir, { recursive: true }),
    mkdir(protectedDir, { recursive: true }),
    mkdir(sessionsDir, { recursive: true }),
  ]);

  await writeFile(join(repoA, "README.md"), "# Alpha\n");
  await writeFile(join(repoA, "src", "alpha.ts"), "export const a = 1;\n");
  await writeFile(join(repoB, "README.md"), "# SCI Skills\n");
  await writeFile(join(repoB, "skills", "bio.md"), "bioinformatics skill\n");
  await writeFile(join(externalDir, "ext.txt"), "external content\n");

  const folders = buildWorkspaceFolderEntries([{ path: repoA }, { path: repoB }]);
  const accessPolicyPlugin = definePlugin({
    name: "@vibeharness/test.multi-access",
    version: "0.1.0",
    provides: [SessionAccessPolicyToken],
  }, (context) => {
    context.provide(SessionAccessPolicyToken, {
      isFullAccess: (sessionId) => sessionId === "full-s",
    });
  });

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "multi-root-dot.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDir } },
      { plugin: workspaceFolderRegistry, config: { workspaceRoot: repoA, folders: [...folders] } },
      { plugin: accessPolicyPlugin },
      { plugin: listDirectory, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: read, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: readMany, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: write, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: edit, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: multiEdit, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: deleteFile, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: moveFile, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: patchTool, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: glob, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: grep, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
      { plugin: diagnostics, config: { workspaceRoot: repoA, protectedRoot: protectedDir } },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const askCtx = { sessionId: "ask-s", runId: "r1" };
    const fullCtx = { sessionId: "full-s", runId: "r2" };

    // 1. list_dir with folder root ".", alias path, and absolute folder path must all succeed!
    const byFolderDot = await catalog.execute("list_dir", {
      folder: "SCI-Skills-3.0.2",
      path: ".",
    }, askCtx);
    expect(byFolderDot.isError).not.toBe(true);
    expect(byFolderDot.content).toContain("README.md");
    expect(byFolderDot.content).toContain("skills");

    const byAbsFolder = await catalog.execute("list_dir", { path: repoB }, askCtx);
    expect(byAbsFolder.isError).not.toBe(true);
    expect(byAbsFolder.content).toContain("README.md");

    const byAliasPath = await catalog.execute("list_dir", { path: "SCI-Skills-3.0.2" }, askCtx);
    expect(byAliasPath.isError).not.toBe(true);
    expect(byAliasPath.content).toContain("skills");

    // 2. read & read_many across folders (including redundant folder+alias tolerance)
    const readRedundant = await catalog.execute("read", {
      folder: "SCI-Skills-3.0.2",
      path: "SCI-Skills-3.0.2/README.md",
    }, askCtx);
    expect(readRedundant.isError).not.toBe(true);
    expect(readRedundant.content).toContain("# SCI Skills");

    const batchRead = await catalog.execute("read_many", {
      paths: ["RepoAlpha/README.md", "SCI-Skills-3.0.2/README.md"],
    }, askCtx);
    expect(batchRead.isError).not.toBe(true);
    expect(batchRead.content).toContain("# Alpha");
    expect(batchRead.content).toContain("# SCI Skills");

    // 3. multi_edit, patch, move_file, delete_file across secondary folder
    const me = await catalog.execute("multi_edit", {
      folder: "SCI-Skills-3.0.2",
      path: "skills/bio.md",
      edits: [{ oldText: "bioinformatics skill", newText: "updated bio skill" }],
    }, askCtx);
    expect(me.isError).not.toBe(true);

    const patched = await catalog.execute("patch", {
      patch: [
        "*** Begin Patch",
        "*** Add File: SCI-Skills-3.0.2/skills/extra.md",
        "+extra content",
        "*** End Patch",
      ].join("\n"),
    }, askCtx);
    expect(patched.isError).not.toBe(true);

    const moved = await catalog.execute("move_file", {
      folder: "SCI-Skills-3.0.2",
      from: "skills/extra.md",
      to: "skills/renamed.md",
    }, askCtx);
    expect(moved.isError).not.toBe(true);

    const deleted = await catalog.execute("delete_file", {
      path: "SCI-Skills-3.0.2/skills/renamed.md",
    }, askCtx);
    expect(deleted.isError).not.toBe(true);

    // 4. diagnostics on secondary folder root "." must not fail with workspace escape
    const diag = await catalog.execute("diagnostics", {
      folder: "SCI-Skills-3.0.2",
      path: ".",
    }, askCtx);
    expect(diag.isError).not.toBe(true);

    // 5. Full Access with external directory passed as `folder` or multi-folder relative `../`
    const extList = await catalog.execute("list_dir", {
      folder: externalDir,
      path: ".",
    }, fullCtx);
    expect(extList.isError).not.toBe(true);
    expect(extList.content).toContain("ext.txt");

    const extRelRead = await catalog.execute("read", {
      path: "../external-skills/ext.txt",
    }, fullCtx);
    expect(extRelRead.isError).not.toBe(true);
    expect(extRelRead.content).toContain("external content");
  } finally {
    await runtime.dispose();
  }
});
