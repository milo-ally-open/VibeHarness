import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type ApprovalRuleKind = "tool" | "path" | "command-exact" | "command-prefix";

export interface ApprovalRule {
  readonly id: string;
  readonly tool: string;
  readonly match: {
    readonly kind: ApprovalRuleKind;
    readonly value: string;
    readonly fileSha?: string;
  };
  readonly createdAt: string;
}

export interface ApprovalRuleMatchInput {
  readonly tool: string;
  readonly command?: string;
  readonly targets?: readonly { readonly path: string; readonly version: string }[];
}

export const APPROVAL_RULES_DIRECTORY = ".vibeharness";
export const APPROVAL_RULES_FILE = join(APPROVAL_RULES_DIRECTORY, "approvals.json");
const maxRules = 200;
const shellMeta = /[;&|><`$(){}[\]\n\r]/;
const ruleKinds = new Set<ApprovalRuleKind>([
  "tool",
  "path",
  "command-exact",
  "command-prefix",
]);

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function safeRulesPath(workspace: string, create: boolean): Promise<string | null> {
  const root = await realpath(resolve(workspace));
  const directory = join(root, APPROVAL_RULES_DIRECTORY);
  const info = await lstat(directory).catch((error: unknown) => {
    if (isMissingPath(error)) return null;
    throw error;
  });
  if (!info && !create) return null;
  if (info?.isSymbolicLink()) throw new TypeError("Approval rules directory cannot be a symbolic link.");
  if (info && !info.isDirectory()) throw new TypeError("Approval rules path must be a directory.");
  if (!info) await mkdir(directory);
  const actualDirectory = await realpath(directory);
  if (actualDirectory !== root && !actualDirectory.startsWith(`${root}${sep}`)) {
    throw new TypeError("Approval rules directory escapes the workspace.");
  }
  const file = join(actualDirectory, "approvals.json");
  const fileInfo = await lstat(file).catch((error: unknown) => {
    if (isMissingPath(error)) return null;
    throw error;
  });
  if (fileInfo?.isSymbolicLink()) throw new TypeError("Approval rules file cannot be a symbolic link.");
  if (fileInfo && !fileInfo.isFile()) throw new TypeError("Approval rules path must be a file.");
  return file;
}

function parseRule(value: unknown): ApprovalRule | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const rule = value as Record<string, unknown>;
  const match = rule.match as Record<string, unknown> | undefined;
  if (typeof rule.id !== "string" || typeof rule.tool !== "string"
    || typeof rule.createdAt !== "string" || !match
    || typeof match.kind !== "string" || !ruleKinds.has(match.kind as ApprovalRuleKind)
    || typeof match.value !== "string") return undefined;
  return {
    id: rule.id,
    tool: rule.tool,
    match: {
      kind: match.kind as ApprovalRuleKind,
      value: match.value,
      ...(typeof match.fileSha === "string" ? { fileSha: match.fileSha } : {}),
    },
    createdAt: rule.createdAt,
  };
}

export async function readApprovalRules(workspace: string): Promise<ApprovalRule[]> {
  const file = await safeRulesPath(workspace, false);
  if (!file) return [];
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as { rules?: unknown };
    return Array.isArray(raw.rules)
      ? raw.rules.map(parseRule).filter((rule): rule is ApprovalRule => rule !== undefined)
      : [];
  } catch (error) {
    if (isMissingPath(error)) return [];
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

async function writeRules(workspace: string, rules: readonly ApprovalRule[]): Promise<void> {
  const file = await safeRulesPath(workspace, true);
  if (!file) throw new Error("Approval rules path could not be prepared.");
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify({ version: 1, rules: rules.slice(-maxRules) }, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function addApprovalRule(
  workspace: string,
  input: {
    readonly tool: string;
    readonly kind: ApprovalRuleKind;
    readonly value: string;
    readonly fileSha?: string;
  },
): Promise<ApprovalRule> {
  if (!input.tool.trim() || !input.value.trim()) throw new TypeError("Approval rules need a tool and match value.");
  const rules = await readApprovalRules(workspace);
  const retained = rules.filter((rule) => !(rule.tool === input.tool
    && rule.match.kind === input.kind
    && rule.match.value === input.value));
  const rule: ApprovalRule = {
    id: randomUUID(),
    tool: input.tool,
    match: {
      kind: input.kind,
      value: input.value,
      ...(input.fileSha ? { fileSha: input.fileSha } : {}),
    },
    createdAt: new Date().toISOString(),
  };
  await writeRules(workspace, [...retained, rule]);
  return rule;
}

export async function removeApprovalRule(workspace: string, id: string): Promise<boolean> {
  const rules = await readApprovalRules(workspace);
  const retained = rules.filter((rule) => rule.id !== id);
  if (retained.length === rules.length) return false;
  await writeRules(workspace, retained);
  return true;
}

export async function clearApprovalRules(workspace: string): Promise<number> {
  const rules = await readApprovalRules(workspace);
  if (rules.length > 0) await writeRules(workspace, []);
  return rules.length;
}

export function toRulePath(workspace: string, absolutePath: string): string {
  const relativePath = relative(resolve(workspace), resolve(absolutePath));
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`)
    || isAbsolute(relativePath)) {
    return absolutePath.split(sep).join("/");
  }
  return relativePath.split(sep).join("/");
}

export function commandPrefix(command: string): string | undefined {
  const trimmed = command.trim();
  if (!trimmed || shellMeta.test(trimmed)) return undefined;
  const [executable, subcommand, third] = trimmed.split(/\s+/).filter(Boolean);
  if (!executable || !subcommand || !/^[A-Za-z0-9._-]+$/.test(executable)
    || !/^[A-Za-z0-9._-]+$/.test(subcommand)) return undefined;
  if (["npm", "pnpm", "yarn", "bun"].includes(executable)) {
    if (["exec", "dlx"].includes(subcommand)) return undefined;
    if (subcommand === "run" && third && /^[A-Za-z0-9:._-]+$/.test(third)) {
      return `${executable} run ${third}`;
    }
  }
  return `${executable} ${subcommand}`;
}

function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

function matchesPrefix(command: string, prefix: string): boolean {
  const normalized = normalizeCommand(command);
  if (shellMeta.test(normalized)) return false;
  return normalized === prefix || normalized.startsWith(`${prefix} `)
    || normalized.startsWith(`${prefix}:`);
}

export function matchApprovalRule(
  rules: readonly ApprovalRule[],
  input: ApprovalRuleMatchInput,
): ApprovalRule | undefined {
  const matchingTool = rules.filter((rule) => rule.tool === input.tool);
  if (!matchingTool.length) return undefined;
  if (input.targets?.length) {
    const pathRules = matchingTool.filter((rule) => rule.match.kind === "path");
    const covered = input.targets.every((target) => pathRules.some((rule) =>
      rule.match.value === target.path
        && (rule.match.fileSha === undefined || rule.match.fileSha === target.version)));
    return covered ? pathRules[0] : undefined;
  }
  if (input.command !== undefined) {
    const exact = matchingTool.find((rule) => rule.match.kind === "command-exact"
      && normalizeCommand(rule.match.value) === normalizeCommand(input.command!));
    return exact ?? matchingTool.find((rule) => rule.match.kind === "command-prefix"
      && matchesPrefix(input.command!, rule.match.value));
  }
  return matchingTool.find((rule) => rule.match.kind === "tool");
}
