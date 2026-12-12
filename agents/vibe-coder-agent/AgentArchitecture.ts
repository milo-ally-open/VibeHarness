import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

const RoleSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(80),
  instructions: z.string().trim().min(1).max(4_000),
  maxTokens: z.number().int().min(1_000).max(200_000),
  maxToolCalls: z.number().int().min(1).max(500),
});

export const AgentArchitectureSchema = z.object({
  maxDepth: z.number().int().min(0).max(5),
  maxChildrenPerRun: z.number().int().min(0).max(20),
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
      maxTokens: 30_000,
      maxToolCalls: 24,
    },
    {
      id: "researcher",
      name: "研究员",
      instructions: "优先收集证据、比较方案并说明不确定性；不要擅自修改文件。",
      maxTokens: 20_000,
      maxToolCalls: 16,
    },
    {
      id: "implementer",
      name: "实现者",
      instructions: "按任务直接实现改动，检查受影响的行为并报告文件与结果。",
      maxTokens: 40_000,
      maxToolCalls: 32,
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
    if (isMissingFile(error)) return DEFAULT_AGENT_ARCHITECTURE;
    throw error;
  }
}

export async function saveAgentArchitecture(
  value: unknown,
  workspaceRoot = process.env.VIBEHARNESS_WORKSPACE_ROOT ?? process.cwd(),
): Promise<AgentArchitecture> {
  const architecture = parseAgentArchitecture(value);
  const path = architectureFilePath(workspaceRoot);
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(architecture, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporaryPath, path);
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

export function architectureFilePath(workspaceRoot: string): string {
  const configRoot = process.env.VIBEHARNESS_CONFIG_DIR
    ?? process.env.XDG_CONFIG_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".config");
  const workspaceKey = createHash("sha256")
    .update(resolve(workspaceRoot))
    .digest("hex");
  return join(configRoot, "VibeHarness", "agents", workspaceKey, "architecture.json");
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ENOENT";
}
