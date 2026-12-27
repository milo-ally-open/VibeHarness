import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  buildWorkspaceFolderEntries,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

export const RULES_DIRECTORY = join(".vibeharness", "rules");
export const MAX_RULE_NAME_LENGTH = 64;
export const MAX_RULE_BYTES = 64 * 1024;

const MAX_RULES_PROMPT_TOKENS = 3_000;
const MAX_RULE_PROMPT_TOKENS = 1_500;
const RULE_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x11ff],
  [0x3000, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0xff00, 0xffef],
];

export interface RuleSummary {
  readonly name: string;
  readonly title: string;
  readonly size: number;
  readonly mtime: string | null;
}

export interface RuleRecord {
  readonly name: string;
  readonly content: string;
  readonly mtime: string | null;
}

export interface RuleFrontmatter {
  readonly priority: number;
  readonly enabled: boolean;
  readonly budget: number | null;
}

const EMPTY_FRONTMATTER: RuleFrontmatter = {
  priority: 0,
  enabled: true,
  budget: null,
};

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function workspaceRoot(workspace: string): Promise<string> {
  return realpath(resolve(workspace));
}

async function safePath(workspace: string, relativePath: string): Promise<string> {
  if (isAbsolute(relativePath)) throw new TypeError("Rule paths must be workspace-relative.");
  const root = await workspaceRoot(workspace);
  const target = resolve(root, relativePath);
  if (!isWithin(root, target)) throw new TypeError("Rule path escapes the workspace.");
  const actual = await realpath(target);
  if (!isWithin(root, actual)) throw new TypeError("Resolved rule path escapes the workspace.");
  return actual;
}

async function ensureWorkspaceDirectory(
  workspace: string,
  relativePath: string,
): Promise<string> {
  const root = await workspaceRoot(workspace);
  const target = resolve(root, relativePath);
  if (!isWithin(root, target)) throw new TypeError("Rule path escapes the workspace.");
  const existing = await lstat(target).catch((error: unknown) => {
    if (isMissingPath(error)) return null;
    throw error;
  });
  if (existing?.isSymbolicLink()) {
    const actual = await realpath(target).catch(() => undefined);
    if (actual && !isWithin(root, actual)) {
      throw new TypeError("Resolved rule path escapes the workspace.");
    }
    throw new TypeError("Rule directories cannot be symbolic links.");
  }
  if (existing && !existing.isDirectory()) {
    throw new TypeError("Rule path is not a directory.");
  }
  if (!existing) await mkdir(target);
  const actual = await realpath(target);
  if (!isWithin(root, actual)) throw new TypeError("Resolved rule path escapes the workspace.");
  return actual;
}

async function safeRulesDirectory(workspace: string): Promise<string | null> {
  try {
    const directory = await safePath(workspace, RULES_DIRECTORY);
    return (await stat(directory)).isDirectory() ? directory : null;
  } catch {
    return null;
  }
}

async function ruleFilePath(workspace: string, name: string): Promise<string> {
  if (!isValidRuleName(name)) throw new TypeError("Invalid rule name.");
  return safePath(workspace, join(RULES_DIRECTORY, `${name}.md`));
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

function ruleTitle(name: string, content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^#{1,6}\s+(.+?)\s*$/.exec(line.trim());
    if (match) return match[1]!.slice(0, 120);
  }
  return name;
}

export function isValidRuleName(name: string): boolean {
  return name.length <= MAX_RULE_NAME_LENGTH && RULE_NAME_PATTERN.test(name);
}

export function rulesDirectoryFor(workspace: string): string {
  return join(workspace, RULES_DIRECTORY);
}

export async function listRules(workspace: string): Promise<RuleSummary[]> {
  const directory = await safeRulesDirectory(workspace);
  if (!directory) return [];
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const rules: RuleSummary[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    const name = entry.name.slice(0, -3);
    if (!isValidRuleName(name)) continue;
    const path = join(directory, entry.name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) continue;
    const content = await readFile(path, "utf8").catch(() => "");
    rules.push({
      name,
      title: ruleTitle(name, content),
      size: info.size,
      mtime: info.mtime.toISOString(),
    });
  }
  return rules.sort((left, right) => left.name.localeCompare(right.name));
}

export async function readRule(workspace: string, name: string): Promise<RuleRecord | null> {
  if (!isValidRuleName(name)) return null;
  let path: string;
  try {
    path = await ruleFilePath(workspace, name);
  } catch (error) {
    if (isMissingPath(error)) return null;
    throw error;
  }
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const content = await readFile(path, "utf8").catch(() => null);
  if (content === null) return null;
  return { name, content, mtime: info.mtime.toISOString() };
}

export async function writeRule(
  workspace: string,
  name: string,
  content: string,
): Promise<void> {
  if (!isValidRuleName(name)) {
    throw new TypeError("Rule names must be lowercase kebab-case, up to 64 characters.");
  }
  if (Buffer.byteLength(content, "utf8") > MAX_RULE_BYTES) {
    throw new RangeError(`Rule content is limited to ${MAX_RULE_BYTES / 1024} KB.`);
  }

  await ensureWorkspaceDirectory(workspace, ".vibeharness");
  const directory = await ensureWorkspaceDirectory(workspace, RULES_DIRECTORY);
  const destination = join(directory, `${name}.md`);
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  const normalized = content.endsWith("\n") ? content : `${content}\n`;

  try {
    const existing = await lstat(destination).catch(() => null);
    if (existing?.isSymbolicLink()) {
      const actual = await realpath(destination);
      if (!isWithin(await workspaceRoot(workspace), actual)) {
        throw new TypeError("Rule file symlink escapes the workspace.");
      }
    }
    await writeFile(temporary, normalized, { encoding: "utf8", flag: "wx" });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function deleteRule(workspace: string, name: string): Promise<boolean> {
  if (!isValidRuleName(name)) return false;
  let path: string;
  try {
    path = await ruleFilePath(workspace, name);
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}

export function parseRuleFrontmatter(content: string): RuleFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (!match) return EMPTY_FRONTMATTER;
  const result = { ...EMPTY_FRONTMATTER };
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([A-Za-z_-]+)\s*:\s*(.*?)\s*$/.exec(line.trim());
    if (!pair) continue;
    const [, key, raw] = pair;
    if (key === "priority") {
      const value = Number(raw);
      if (Number.isFinite(value)) result.priority = Math.floor(value);
    } else if (key === "enabled") {
      result.enabled = raw!.toLowerCase() !== "false";
    } else if (key === "budget") {
      const value = Number(raw);
      if (Number.isFinite(value) && value > 0) result.budget = Math.floor(value);
    }
  }
  return result;
}

export function stripRuleFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
  return match ? content.slice(match[0].length).trim() : content.trim();
}

function isCjk(code: number): boolean {
  return CJK_RANGES.some(([start, end]) => code >= start && code <= end);
}

function estimateTokens(text: string): number {
  let cjk = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (isCjk(text.charCodeAt(index))) cjk += 1;
  }
  return cjk + Math.ceil((text.length - cjk) / 4);
}

function sliceHeadToTokens(text: string, budget: number): string {
  let used = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    const cost = isCjk(code) ? 1 : 0.25;
    if (used + cost > budget) break;
    used += cost;
    index += 1;
  }
  if (index > 0 && index < text.length) {
    const code = text.charCodeAt(index);
    if (code >= 0xdc00 && code <= 0xdfff) index -= 1;
  }
  return text.slice(0, index);
}

export async function loadRulesForInstructions(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
): Promise<string | undefined> {
  const folders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  if (!folders.length) return undefined;
  const multiFolder = folders.length > 1;
  const records: Array<{ label: string; frontmatter: RuleFrontmatter; content: string }> = [];
  for (const folder of folders) {
    const summaries = await listRules(folder.path).catch(() => []);
    for (const summary of summaries) {
      const record = await readRule(folder.path, summary.name).catch(() => null);
      if (!record?.content.trim()) continue;
      const frontmatter = parseRuleFrontmatter(record.content);
      if (!frontmatter.enabled) continue;
      records.push({
        label: multiFolder ? `[${folder.alias}] ${summary.name}` : summary.name,
        frontmatter,
        content: stripRuleFrontmatter(record.content),
      });
    }
  }
  records.sort((left, right) => right.frontmatter.priority - left.frontmatter.priority);

  const blocks: string[] = [];
  let used = 0;
  for (const record of records) {
    const budget = record.frontmatter.budget ?? MAX_RULE_PROMPT_TOKENS;
    const body = estimateTokens(record.content) > budget
      ? `${sliceHeadToTokens(record.content, budget)}\n... [rule truncated]`
      : record.content;
    const block = `### ${record.label}\n${body}`;
    if (used + estimateTokens(block) > MAX_RULES_PROMPT_TOKENS) {
      blocks.push("... [more project rules omitted to fit the context budget]");
      break;
    }
    blocks.push(block);
    used += estimateTokens(block);
  }
  if (!blocks.length) return undefined;
  return [
    "Project rules (follow these unless they conflict with tool approval or safety rules):",
    "",
    blocks.join("\n\n"),
  ].join("\n");
}
