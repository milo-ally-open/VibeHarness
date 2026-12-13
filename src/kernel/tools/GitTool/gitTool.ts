import {
  ToolCatalogToken,
  createNumericToolProgram,
  definePlugin,
  defineTool,
  type ToolCatalog,
} from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import {
  commitGitChanges,
  createGitBranch,
  discardGitPaths,
  getGitDiff,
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
const actionSchema = z.enum([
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
  path: z.string().optional(),
  staged: z.boolean().optional(),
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
        "Inspect and manage Git in the current workspace. Read actions: status, diff, log, branches.",
        "Write actions require host approval. Remote pull uses fast-forward only; force push uses a lease.",
      ].join(" "),
      inputSchema,
      timeoutMs: 30_000,
      permissions: ["workspace:git"],
      taskWorkspace: true,
      maxOutputBytes: 64_000,
    },
    execute: async (input) => {
      try {
        return {
          content: await executeGitAction(
            workspace,
            input,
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
    case "status": {
      const status = await getGitStatus(workspace);
      return [
        `${status.root} · ${status.branch} · ahead ${status.ahead} / behind ${status.behind}`,
        ...status.files.map((file) => `${file.index}${file.worktree} ${file.path}`),
      ].join("\n");
    }
    case "diff": {
      if (!input.path) throw new TypeError("git diff requires path.");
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
