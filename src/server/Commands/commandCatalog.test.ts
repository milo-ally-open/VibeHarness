import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCommandCatalog,
  discoverMarkdownCommands,
  expandCommandTemplate,
} from "./commandCatalog.js";

test("Markdown commands use workspace precedence and merge with active plugin commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-command-catalog-"));
  const workspace = join(root, "workspace");
  const user = join(root, "user");
  await mkdir(workspace, { recursive: true });
  await mkdir(user, { recursive: true });
  await writeFile(join(workspace, "review.md"), [
    "---",
    "description: Workspace review",
    "---",
    "Review this change: $ARGUMENTS",
  ].join("\n"));
  await writeFile(join(user, "review.md"), "User version must be shadowed.");
  await writeFile(join(user, "explain.md"), "Explain the codebase.");

  const catalog = createCommandCatalog({
    roots: [
      { directory: workspace, boundary: root, source: "workspace" },
      { directory: user, boundary: root, source: "user" },
    ],
    extensions: {
      listCommands: () => [
        { name: "review", source: "plugin:review-plugin" },
        { name: "release", description: "Prepare a release", source: "plugin:release" },
      ],
      listExtensions: () => [
        { id: "release", name: "Release Helper" },
      ],
      resolveCommand: async (text) => text === "/release 1.2" ? "Release 1.2" : null,
    },
  });

  try {
    expect(await catalog.list()).toEqual([
      { name: "explain", source: "user" },
      {
        name: "release",
        description: "Prepare a release",
        source: "plugin:release",
        pluginName: "Release Helper",
      },
      { name: "review", description: "Workspace review", source: "workspace" },
    ]);
    await expect(catalog.resolve("/review src/main.ts"))
      .resolves.toBe("Review this change: src/main.ts");
    await expect(catalog.resolve("/explain"))
      .resolves.toBe("Explain the codebase.");
    await expect(catalog.resolve("/release 1.2")).resolves.toBe("Release 1.2");
    await expect(catalog.resolve(
      "【插件命令】Release Helper · release · release\n\n/release 1.2",
    )).resolves.toBe(
      "【插件命令】Release Helper · release · release\n\nRelease 1.2",
    );
    await expect(catalog.resolve("/unknown")).resolves.toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("command templates append arguments when no placeholder exists and rescan edited files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-command-template-"));
  const workspace = join(root, "workspace");
  const outside = join(root, "outside.md");
  const externalDirectory = join(root, "external-commands");
  await mkdir(workspace, { recursive: true });
  await mkdir(externalDirectory, { recursive: true });
  const commandPath = join(workspace, "status.md");
  await writeFile(commandPath, "Show repository status.");
  await writeFile(outside, "Do not follow this symlink.");
  await symlink(outside, join(workspace, "escape.md")).catch(() => undefined);
  await writeFile(join(externalDirectory, "outside.md"), "Outside command root.");
  await symlink(externalDirectory, join(workspace, "linked-commands"), "junction")
    .catch(() => undefined);

  try {
    expect(expandCommandTemplate("Summarize.", "  the staged changes  "))
      .toBe("Summarize.\n\nArguments: the staged changes");
    expect(await discoverMarkdownCommands([{
      directory: workspace,
      boundary: workspace,
      source: "workspace",
    }]))
      .toEqual([{ name: "status", source: "workspace", body: "Show repository status." }]);
    expect(await discoverMarkdownCommands([{
      directory: join(workspace, "linked-commands"),
      boundary: workspace,
      source: "workspace",
    }])).toEqual([]);
    await writeFile(commandPath, "Updated status instruction.");
    expect(await discoverMarkdownCommands([{
      directory: workspace,
      boundary: workspace,
      source: "workspace",
    }]))
      .toEqual([{ name: "status", source: "workspace", body: "Updated status instruction." }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
