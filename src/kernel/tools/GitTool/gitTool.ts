import {
  ToolCatalogToken,
  createNumericToolProgram,
  definePlugin,
  defineTool,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  commitGitChanges,
  createGitBranch,
  discardGitPaths,
  getGitDiff,
  getGitRepositoryDiff,
  getGitStatus,
  listGitBranches,
  listGitCommits,
  pullGitChanges,
  pushGitChanges,
  stageAllGitChanges,
  stageGitPaths,
  switchGitBranch,
  unstageGitPaths,
} from "../../git/module.js";

const configSchema = z.object({ workspaceRoot: z.string().min(1) });
import {
  findWorkspaceFolder,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";
import { currentWorkspaceFolderId } from "../../workspace/Folders/workspaceFolderScope.js";
const actionSchema = z.enum([
  "repos",
  "status",
  "diff",
  "log",
  "branches",
  "stage",
  "unstage",
  "stage_all",
  "commit",
  "branch_create",
  "branch_switch",
  "discard",
  "pull",
  "push",
]);
const inputSchema = z.object({
  action: actionSchema,
  folder: z.string().trim().min(1).optional(),
  path: z.string().optional(),
  staged: z.boolean().optional(),
  summary: z.boolean().optional(),
  paths: z.array(z.string()).max(200).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  message: z.string().max(8_000).optional(),
  name: z.string().max(200).optional(),
  force: z.boolean().optional(),
});

export const git = definePlugin({
  name: "@vibeharness/agent.git",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const workspace = await realpath(resolve(context.config.workspaceRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const logLimitProgram = createNumericToolProgram({
    toolId: "git",
    operation: "set_default_log_limit",
    setting: "defaultLogEntries",
    initialValue: 20,
    minimum: 1,
    maximum: 100,
    constraints: [
      "The default commit history size must be between 1 and 100 entries.",
      "Workspace scoping, approval requirements, and remote safety rules cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "git",
      description: [
        "Inspect and manage Git in the current workspace. Read actions: repos, status, diff, log, branches.",
        "diff without path returns all tracked changes in one call; staged=true selects the index, summary=true returns repository diff statistics. Untracked files are listed by status; use path to inspect one.",
        "Write actions require host approval. Remote pull uses fast-forward only; force push uses a lease.",
      ].join(" "),
      inputSchema,
      timeoutMs: 30_000,
      permissions: ["workspace:git"],
      taskWorkspace: true,
      maxOutputBytes: 64_000,
    },
    execute: async (input, execution) => {
      try {
        const workspaceFolders = resolvePluginWorkspaceFolders(context, workspace);
        const allowOutsideWorkspace = await sessionHasFullAccess(context, execution.sessionId);
        if (input.action === "repos") {
          const lines = await Promise.all(workspaceFolders.map(async (folder) => {
            try {
              const status = await getGitStatus(await realpath(folder.path));
              return `${folder.alias} (${status.root}) · ${status.branch} · ${status.files.length} changed · ahead ${status.ahead} / behind ${status.behind}`;
            } catch {
              return `${folder.alias} (${folder.path}) · not a git repository`;
            }
          }));
          return { content: lines.join("\n") };
        }
        const inferredFolder = input.folder
          ?? inferFolderAliasFromGitPath(workspaceFolders, input.path ?? input.paths?.[0]);
        const targetFolder = await resolveGitTargetFolder(
          workspaceFolders,
          inferredFolder,
          allowOutsideWorkspace,
        );
        const normalizedInput = stripFolderPrefixFromGitInput(targetFolder.alias, input);
        return {
          content: await executeGitAction(
            await realpath(targetFolder.path),
            normalizedInput,
            logLimitProgram.value(),
          ),
        };
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        };
      }
    },
    program: logLimitProgram.program,
    commitCandidate: logLimitProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});

async function executeGitAction(
  workspace: string,
  input: z.infer<typeof inputSchema>,
  defaultLogEntries: number,
): Promise<string> {
  switch (input.action) {
    case "repos":
      return "";
    case "status": {
      const status = await getGitStatus(workspace);
      return [
        `${status.root} · ${status.branch} · ahead ${status.ahead} / behind ${status.behind}`,
        ...status.files.map((file) => `${file.index}${file.worktree} ${file.path}`),
      ].join("\n");
    }
    case "diff": {
      if (!input.path || input.path === ".") {
        return await getGitRepositoryDiff(workspace, input.staged === true, input.summary === true) || "(no changes)";
      }
      return await getGitDiff(workspace, input.path, input.staged === true) || "(no changes)";
    }
    case "log": {
      const commits = await listGitCommits(
        workspace,
        input.limit ?? defaultLogEntries,
      );
      return commits.map((commit) =>
        `${commit.shortHash} ${commit.subject} — ${commit.author}`,
      ).join("\n") || "(no commits yet)";
    }
    case "branches": {
      const branches = await listGitBranches(workspace);
      return branches.map((branch) =>
        `${branch.current ? "*" : " "} ${branch.name}${branch.upstream ? ` → ${branch.upstream}` : ""}`,
      ).join("\n") || "(no branches yet)";
    }
    case "stage":
      await stageGitPaths(workspace, input.paths);
      return `Staged ${(input.paths ?? []).length} path(s).`;
    case "unstage":
      await unstageGitPaths(workspace, input.paths);
      return `Unstaged ${(input.paths ?? []).length} path(s).`;
    case "stage_all":
      await stageAllGitChanges(workspace);
      return "Staged all workspace changes.";
    case "discard":
      await discardGitPaths(workspace, input.paths);
      return `Discarded ${(input.paths ?? []).length} path(s).`;
    case "commit": {
      if (!input.message) throw new TypeError("git commit requires message.");
      const commit = await commitGitChanges(workspace, input.message);
      return `Committed ${commit.shortHash}: ${commit.subject}`;
    }
    case "branch_create":
      if (!input.name) throw new TypeError("git branch_create requires name.");
      await createGitBranch(workspace, input.name);
      return `Created and switched to ${input.name}.`;
    case "branch_switch":
      if (!input.name) throw new TypeError("git branch_switch requires name.");
      await switchGitBranch(workspace, input.name);
      return `Switched to ${input.name}.`;
    case "pull":
      return await pullGitChanges(workspace);
    case "push":
      return await pushGitChanges(workspace, { force: input.force === true });
  }
}

function inferFolderAliasFromGitPath(
  workspaceFolders: readonly { readonly alias: string }[],
  samplePath?: string,
): string | undefined {
  if (!samplePath) return undefined;
  const normalized = samplePath.replace(/\\/g, "/");
  for (const folder of workspaceFolders) {
    if (normalized.startsWith(`${folder.alias}/`)) return folder.alias;
  }
  return undefined;
}

function stripFolderPrefixFromGitPath(alias: string, candidate: string): string {
  const normalized = candidate.replace(/\\/g, "/");
  const prefix = `${alias}/`;
  return normalized.startsWith(prefix) ? (normalized.slice(prefix.length) || ".") : candidate;
}

function stripFolderPrefixFromGitInput(
  alias: string,
  input: z.infer<typeof inputSchema>,
): z.infer<typeof inputSchema> {
  if (!alias) return input;
  return {
    ...input,
    ...(input.path === undefined ? {} : { path: stripFolderPrefixFromGitPath(alias, input.path) }),
    ...(input.paths === undefined
      ? {}
      : { paths: input.paths.map((item) => stripFolderPrefixFromGitPath(alias, item)) }),
  };
}

async function resolveGitTargetFolder(
  workspaceFolders: readonly { readonly id: string; readonly alias: string; readonly path: string }[],
  requestedFolder?: string,
  allowOutsideWorkspace = false,
) {
  if (requestedFolder) {
    const match = findWorkspaceFolder(workspaceFolders, requestedFolder);
    if (match) return match;
    if (allowOutsideWorkspace && isAbsolute(requestedFolder.trim())) {
      const targetPath = resolve(requestedFolder.trim());
      return {
        id: "host",
        alias: targetPath,
        path: targetPath,
      };
    }
    throw new TypeError(
      `Unknown workspace folder "${requestedFolder}". Available folders: ${workspaceFolders.map((item) => item.alias).join(", ")}.`,
    );
  }
  const selected = workspaceFolders.find((folder) => folder.id === currentWorkspaceFolderId());
  if (selected) return selected;
  if (workspaceFolders.length <= 1) return workspaceFolders[0]!;
  const gitFolders = [];
  for (const folder of workspaceFolders) {
    try {
      await getGitStatus(await realpath(folder.path));
      gitFolders.push(folder);
    } catch {
      // Not a git repository.
    }
  }
  if (gitFolders.length === 1) return gitFolders[0]!;
  if (gitFolders.length > 1) {
    throw new TypeError(
      `Multiple Git repositories exist in this workspace (${gitFolders.map((item) => item.alias).join(", ")}). Specify the 'folder' parameter.`,
    );
  }
  throw new TypeError(
    `No Git repository found in workspace folders (${workspaceFolders.map((item) => item.alias).join(", ")}). Specify the 'folder' parameter.`,
  );
}
