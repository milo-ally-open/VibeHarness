import { createServiceToken, type ServiceToken } from "@vibeharness/sdk";

export interface SubagentToolPolicy {
  begin(sessionId: string, role: string, toolsOverride?: readonly string[]): void;
  finish(sessionId: string): void;
  allowedTools(sessionId: string, availableTools: readonly string[]): ReadonlySet<string> | undefined;
  blockReason(sessionId: string, tool: string, args: unknown): string | undefined;
}

export const SubagentToolPolicyToken: ServiceToken<SubagentToolPolicy> = createServiceToken(
  "vibeharness.agent.subagent-tool-policy",
);

const readOnlyTools = new Set([
  "read",
  "read_many",
  "list_dir",
  "glob",
  "grep",
  "web_fetch",
  "web_search",
  "calculate",
  "spec",
  "memory_read",
  "git",
]);

const commandRoles = new Set(["verifier", "fresh-verifier"]);
const readOnlyGitActions = new Set(["status", "diff", "log", "branches"]);
const readOnlyRoles = new Set([
  "explore",
  "planner",
  "scoper",
  "depth-prober",
  "reviewer",
  "verifier",
  "fresh-verifier",
  "juror",
  "sweeper",
  "goal-checker",
]);

export function createSubagentToolPolicy(): SubagentToolPolicy {
  const policies = new Map<string, {
    readonly role: string;
    readonly tools?: ReadonlySet<string>;
  }>();
  return {
    begin(sessionId, role, toolsOverride) {
      policies.set(sessionId, {
        role,
        ...(toolsOverride === undefined ? {} : { tools: new Set(toolsOverride) }),
      });
    },
    finish(sessionId) { policies.delete(sessionId); },
    allowedTools(sessionId, availableTools) {
      const policy = policies.get(sessionId);
      if (!policy) return undefined;
      const { role } = policy;
      let allowed: Set<string>;
      if (readOnlyRoles.has(role)) {
        allowed = commandRoles.has(role)
          ? new Set([...readOnlyTools, "exec"])
          : readOnlyTools;
      } else {
        allowed = new Set(availableTools.filter((tool) => tool !== "task"));
      }
      return new Set(availableTools.filter((tool) =>
        allowed.has(tool) && (policy.tools === undefined || policy.tools.has(tool))));
    },
    blockReason(sessionId, tool, args) {
      const policy = policies.get(sessionId);
      if (!policy) return undefined;
      const { role } = policy;
      if (tool === "task") {
        return readOnlyRoles.has(role)
          ? `Role '${role}' cannot use 'task'; its task surface is read-only.`
          : `Role '${role}' cannot spawn nested subagents.`;
      }
      if (policy.tools && !policy.tools.has(tool)) {
        return `Role '${role}' cannot use '${tool}'; it is excluded by the workflow role tool policy.`;
      }
      if (readOnlyRoles.has(role)) {
        if (!readOnlyTools.has(tool) && !(commandRoles.has(role) && tool === "exec")) {
          return `Role '${role}' cannot use '${tool}'; its task surface is read-only.`;
        }
        if (tool === "git" && args !== undefined) {
          const action = typeof args === "object" && args !== null
            ? (args as Record<string, unknown>).action
            : undefined;
          if (!readOnlyGitActions.has(String(action))) {
            return `Role '${role}' can use Git only for status, diff, log, or branches.`;
          }
        }
        return undefined;
      }
      return undefined;
    },
  };
}
