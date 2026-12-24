import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { listLearnedSkills, learningRoots } from "../Learning/store.js";

const MAX_SKILL_INDEX_CHARS = 3_000;
const MAX_ALWAYS_BODY_CHARS = 4_000;

export interface SkillEntry {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly always: boolean;
  readonly body: string;
  readonly source: "project" | "user" | "builtin";
  readonly origin: "authored" | "learned" | "builtin";
}

export interface SkillIndex {
  readonly text: string | undefined;
  readonly count: number;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function parseSkill(raw: string): {
  readonly name?: string;
  readonly description?: string;
  readonly always: boolean;
  readonly body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!match) return { always: false, body: raw.trim() };
  const metadata = new Map<string, string>();
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim().replace(/^("|')(.*)\1$/, "$2");
    metadata.set(key, value);
  }
  const name = metadata.get("name");
  const description = metadata.get("description");
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    always: metadata.get("always") === "true",
    body: raw.slice(match[0].length).trim(),
  };
}

async function discoverDirectory(
  owner: string,
  relativeDirectory: string,
  source: SkillEntry["source"],
): Promise<SkillEntry[]> {
  const ownerRoot = await realpath(owner).catch(() => undefined);
  if (!ownerRoot) return [];
  const requestedRoot = resolve(ownerRoot, relativeDirectory);
  let root: string;
  try {
    const info = await lstat(requestedRoot);
    if (!info.isDirectory() || info.isSymbolicLink()) return [];
    root = await realpath(requestedRoot);
  } catch {
    return [];
  }
  if (!within(ownerRoot, root)) return [];

  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const skills: SkillEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const directory = join(root, entry.name);
    const skillFile = join(directory, "SKILL.md");
    try {
      const directoryInfo = await lstat(directory);
      const fileInfo = await lstat(skillFile);
      if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) continue;
      if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) continue;
      const actualFile = await realpath(skillFile);
      if (!within(root, actualFile)) continue;
      const parsed = parseSkill(await readFile(actualFile, "utf8"));
      if (!parsed.description) continue;
      skills.push({
        name: parsed.name || basename(directory),
        description: parsed.description,
        path: actualFile,
        always: parsed.always,
        body: parsed.body,
        source,
        origin: source === "builtin" ? "builtin" : "authored",
      });
    } catch {
      // A malformed or unreadable skill must not block the Agent turn.
    }
  }
  return skills;
}

function projectPath(workspace: string, target: string): string {
  const path = relative(workspace, target);
  return path.split(sep).join("/");
}

function buildSkillIndex(skills: readonly SkillEntry[]): SkillIndex {
  const validSkills = skills.filter((skill) =>
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(skill.name)
      && Boolean(skill.description.trim()),
  ).map((skill) => ({
    ...skill,
    description: skill.description.replace(/[\r\n]+/g, " ").slice(0, 300),
    path: skill.path.replace(/[\r\n]+/g, " "),
  }));
  if (validSkills.length === 0) return { text: undefined, count: 0 };
  const header = "Available skills (use read on the listed SKILL.md path for details):";
  const lines = [header];
  let used = header.length;
  let omitted = 0;
  for (const skill of validSkills) {
    const line = `- ${skill.name}: ${skill.description} (read ${skill.path})`;
    if (used + line.length > MAX_SKILL_INDEX_CHARS && !skill.always) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }
  if (omitted > 0) lines.push(`- ... [${omitted} more skills omitted to fit the context budget]`);

  const alwaysSkills = validSkills.filter((skill) => skill.always && skill.body);
  if (alwaysSkills.length > 0) {
    lines.push("", "Skill details (always-on):");
    for (const skill of alwaysSkills) {
      const body = skill.body.length > MAX_ALWAYS_BODY_CHARS
        ? `${skill.body.slice(0, MAX_ALWAYS_BODY_CHARS)}\n... [skill \"${skill.name}\" truncated]`
        : skill.body;
      lines.push("", `## Skill: ${skill.name}`, body);
    }
  }
  return { text: lines.join("\n"), count: validSkills.length };
}

/** Discovers authored, learned, and packaged entries in precedence order. */
export async function listSkills(
  workspace: string,
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinDirectory?: string,
): Promise<SkillEntry[]> {
  const workspaceRoot = await realpath(workspace).catch(() => undefined);
  const homeRoot = await realpath(homeDirectory).catch(() => undefined);
  if (!workspaceRoot) return [];

  const learning = learningRoots(workspaceRoot, homeRoot ?? workspaceRoot);
  const [projectAuthored, projectLearned, userAuthored, userLearned] = await Promise.all([
    discoverDirectory(workspaceRoot, ".vibeharness/skills", "project"),
    listLearnedSkills(learning.project).catch(() => []),
    homeRoot ? discoverDirectory(homeRoot, ".vibeharness/skills", "user") : Promise.resolve([]),
    homeRoot ? listLearnedSkills(learning.user).catch(() => []) : Promise.resolve([]),
  ]);
  const builtin = builtinDirectory
    ? await discoverDirectory(builtinDirectory, ".", "builtin")
    : [];

  const entries: SkillEntry[] = [
    ...projectAuthored.map((skill) => ({
      ...skill,
      path: projectPath(workspaceRoot, skill.path),
      source: "project" as const,
      origin: "authored" as const,
    })),
    ...projectLearned
      .filter((skill) => skill.status !== "retired")
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        path: projectPath(workspaceRoot, skill.path),
        always: false,
        body: skill.body,
        source: "project" as const,
        origin: "learned" as const,
      })),
    ...userAuthored,
    ...userLearned
      .filter((skill) => skill.status !== "retired")
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        path: resolve(skill.path),
        always: false,
        body: skill.body,
        source: "user" as const,
        origin: "learned" as const,
      })),
    ...builtin,
  ];
  const unique = new Map<string, SkillEntry>();
  for (const skill of entries) {
    if (unique.has(skill.name)) continue;
    unique.set(skill.name, skill);
  }
  // Preserve MeowCode's precedence: project-authored beats project-learned, then user scope.
  const sorted = [...unique.values()].sort((left, right) => left.name.localeCompare(right.name, "en"));
  return sorted;
}

/** Discovers skills and renders the bounded index used by workspace instructions. */
export async function loadSkillIndex(
  workspace: string,
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinDirectory?: string,
): Promise<SkillIndex> {
  return buildSkillIndex(await listSkills(workspace, homeDirectory, builtinDirectory));
}

/** Returns names from user-authored skills so generated skills cannot shadow them. */
export async function listAuthoredSkillNames(
  workspace: string,
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
): Promise<Set<string>> {
  const workspaceRoot = await realpath(workspace).catch(() => undefined);
  const homeRoot = await realpath(homeDirectory).catch(() => undefined);
  if (!workspaceRoot) return new Set();
  const [project, user] = await Promise.all([
    discoverDirectory(workspaceRoot, ".vibeharness/skills", "project"),
    homeRoot
      ? discoverDirectory(homeRoot, ".vibeharness/skills", "user")
      : Promise.resolve([]),
  ]);
  return new Set([...project, ...user].map((skill) => skill.name));
}

/** Canonical roots the read tool may access for user-owned skill files. */
export async function userSkillReadRoots(
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinDirectory?: string,
): Promise<string[]> {
  const homeRoot = await realpath(homeDirectory).catch(() => undefined);
  const roots: string[] = [];
  if (homeRoot) {
    for (const segments of [
      [".vibeharness", "skills"],
      [".vibeharness", "learning", "skills"],
    ]) {
      let current = homeRoot;
      let valid = true;
      for (const segment of segments) {
        const next = join(current, segment);
        const info = await lstat(next).catch(() => undefined);
        if (!info?.isDirectory() || info.isSymbolicLink()) {
          valid = false;
          break;
        }
        current = await realpath(next).catch(() => "");
        if (!current || !within(homeRoot, current)) {
          valid = false;
          break;
        }
      }
      if (valid) roots.push(current);
    }
  }
  if (builtinDirectory) {
    const info = await lstat(builtinDirectory).catch(() => undefined);
    const builtinRoot = await realpath(builtinDirectory).catch(() => undefined);
    if (info?.isDirectory() && !info.isSymbolicLink() && builtinRoot) roots.push(builtinRoot);
  }
  return roots;
}
