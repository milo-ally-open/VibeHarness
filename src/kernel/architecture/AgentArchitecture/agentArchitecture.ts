import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  isMissingFileError,
  resolveGlobalAppConfigRoot,
  resolveGlobalConfigBase,
  resolveOwnedDirectorySegments,
} from "../../platform/storagePaths.js";

const RoleSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(80),
  instructions: z.string().trim().min(1).max(4_000),
  maxTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  maxToolCalls: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  deadlineMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
});

export const AgentArchitectureSchema = z.object({
  maxDepth: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  maxChildrenPerRun: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  roles: z.array(RoleSchema).min(1).max(20),
}).superRefine((value, context) => {
  const ids = new Set<string>();
  for (const [index, role] of value.roles.entries()) {
    if (ids.has(role.id)) {
      context.addIssue({
        code: "custom",
        path: ["roles", index, "id"],
        message: `Role id '${role.id}' is duplicated.`,
      });
    }
    ids.add(role.id);
  }
});

export type AgentArchitecture = z.infer<typeof AgentArchitectureSchema>;
export type AgentRole = AgentArchitecture["roles"][number];

export const DEFAULT_AGENT_ARCHITECTURE: AgentArchitecture = {
  maxDepth: 2,
  maxChildrenPerRun: 5,
  roles: [
    {
      id: "general",
      name: "通用执行者",
      instructions: "独立完成分配的任务，检查结果并向主 Agent 提交简明报告。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "researcher",
      name: "研究员",
      instructions: "优先收集证据、比较方案并说明不确定性；不要擅自修改文件。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "explore",
      name: "探索者",
      instructions: "只读检索工作区，追踪相关调用与证据；不要修改文件或运行命令。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "planner",
      name: "规划者",
      instructions: "只读分析现状并给出带文件路径、顺序和验证方式的实施计划。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "scoper",
      name: "范围审查员",
      instructions: "只读确定允许修改的路径、不可改变的契约和明确排除项，并提供代码证据。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "depth-prober",
      name: "深度探查员",
      instructions: "只读追踪数据流、调用点和边界条件，逐条验证计划假设并提供 file:line 证据。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "implementer",
      name: "实现者",
      instructions: "严格按分配范围实现，先读受影响文件，完成后运行相关验证并报告真实结果。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "reviewer",
      name: "独立评审员",
      instructions: "只读审查正确性、安全性、边界情况和周边一致性；按严重程度报告问题和 file:line 证据。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "verifier",
      name: "验证员",
      instructions: "运行分配的验证命令并记录每条命令的退出码；不能修改文件或弱化测试。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "fresh-verifier",
      name: "独立复验员",
      instructions: "独立运行验证命令，判断用户可见行为；不能修改文件，未实际运行的检查必须判失败。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "juror",
      name: "终审员",
      instructions: "独立核对目标与证据，默认失败；只有亲自查看证据并确认所有要求满足时才给 PASS。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "sweeper",
      name: "收敛检查员",
      instructions: "只读检查调用方、同类模块和遗留引用，确认改动已在相关范围内收敛。",
      maxTokens: null,
      maxToolCalls: null,
    },
    {
      id: "goal-checker",
      name: "目标核对员",
      instructions: "逐条核对用户原始要求，并为每项提供亲自查看的文件或命令证据；无证据即未满足。",
      maxTokens: null,
      maxToolCalls: null,
    },
  ],
};

export function parseAgentArchitecture(value: unknown): AgentArchitecture {
  return AgentArchitectureSchema.parse(value);
}

export async function readAgentArchitecture(
  workspaceRoot = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
): Promise<AgentArchitecture> {
  try {
    const content = await readFile(architectureFilePath(workspaceRoot), "utf8");
    return parseAgentArchitecture(JSON.parse(content));
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  if (workspaceRoot.trim()) {
    try {
      const legacy = await readFile(legacyArchitectureFilePath(workspaceRoot), "utf8");
      return parseAgentArchitecture(JSON.parse(legacy));
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
  }
  return DEFAULT_AGENT_ARCHITECTURE;
}

export async function saveAgentArchitecture(
  value: unknown,
  workspaceRoot = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
): Promise<AgentArchitecture> {
  const architecture = parseAgentArchitecture(value);
  const directory = await resolveOwnedDirectorySegments(
    resolveGlobalConfigBase(),
    ["VibeHarness"],
    true,
    "Agent architecture",
  );
  if (!directory) throw new Error("Agent architecture storage directory is unavailable.");
  const path = join(directory, "architecture.json");
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(architecture, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporaryPath, path);
  void workspaceRoot;
  return architecture;
}

export function findAgentRole(
  architecture: AgentArchitecture,
  roleId: string | undefined,
): AgentRole {
  const role = architecture.roles.find((candidate) => candidate.id === (roleId || "general"));
  if (!role) throw new Error(`Unknown child Agent role '${roleId}'.`);
  return role;
}

export function findCustomRoleBase(architecture: AgentArchitecture): AgentRole {
  return architecture.roles.find((role) => role.id === "general")
    ?? architecture.roles[0]!;
}

export function architectureFilePath(_workspaceRoot?: string): string {
  return join(resolveGlobalAppConfigRoot(), "architecture.json");
}

function legacyArchitectureFilePath(workspaceRoot: string): string {
  const workspaceKey = createHash("sha256")
    .update(resolve(workspaceRoot))
    .digest("hex");
  return join(resolveGlobalAppConfigRoot(), "agents", workspaceKey, "architecture.json");
}
