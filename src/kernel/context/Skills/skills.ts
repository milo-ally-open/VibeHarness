import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { listLearnedSkills, learningRoots } from "../Learning/store.js";
import { pluginComponentPaths } from "../../extensions/Manifest/pluginComponents.js";
import {
  buildWorkspaceFolderEntries,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_SKILL_INDEX_CHARS = 3_000;
const MAX_ALWAYS_BODY_CHARS = 4_000;

export interface SkillEntry {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly absolutePath?: string;
  readonly baseDir?: string;
  readonly hasScripts?: boolean;
  readonly hasReferences?: boolean;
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

async function hasSubdirectory(directory: string, name: string): Promise<boolean> {
  const info = await lstat(join(directory, name)).catch(() => undefined);
  return Boolean(info?.isDirectory() && !info.isSymbolicLink());
}

async function readSkillDirectory(
  directory: string,
  boundary: string,
  source: SkillEntry["source"],
  fallbackName: string,
): Promise<SkillEntry | undefined> {
  const skillFile = join(directory, "SKILL.md");
  try {
    const directoryInfo = await lstat(directory);
    const fileInfo = await lstat(skillFile);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) return undefined;
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) return undefined;
    const actualDir = await realpath(directory);
    const actualFile = await realpath(skillFile);
    if (!within(boundary, actualDir) || !within(boundary, actualFile)) return undefined;
    const parsed = parseSkill(await readFile(actualFile, "utf8"));
    if (!parsed.description) return undefined;
    const [hasScripts, hasReferences] = await Promise.all([
      hasSubdirectory(actualDir, "scripts"),
      hasSubdirectory(actualDir, "references"),
    ]);
    return {
      name: parsed.name || fallbackName,
      description: parsed.description,
      path: actualFile,
      absolutePath: actualFile,
      baseDir: actualDir,
      ...(hasScripts ? { hasScripts: true } : {}),
      ...(hasReferences ? { hasReferences: true } : {}),
      always: parsed.always,
      body: parsed.body,
      source,
      origin: source === "builtin" ? "builtin" : "authored",
    };
  } catch {
    return undefined;
  }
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
    const skill = await readSkillDirectory(directory, root, source, entry.name);
    if (skill) skills.push(skill);
  }
  return skills;
}

async function discoverPluginSkills(pluginDirectories: readonly string[]): Promise<SkillEntry[]> {
  const skills: SkillEntry[] = [];
  for (const directory of pluginDirectories) {
    const root = await realpath(directory).catch(() => undefined);
    if (!root) continue;
    const rootSkill = await readSkillDirectory(root, root, "user", root.split(sep).pop() || "plugin");
    if (rootSkill) skills.push(rootSkill);
    const components = await pluginComponentPaths(root);
    for (const directory of components.skills) {
      skills.push(...await discoverDirectory(root, relative(root, directory), "user"));
    }
  }
  return skills;
}

/** Agent Skills may be grouped in subdirectories under .agents/skills. */
async function discoverAgentSkills(owner: string, source: SkillEntry["source"]): Promise<SkillEntry[]> {
  const ownerRoot = await realpath(owner).catch(() => undefined);
  if (!ownerRoot) return [];
  const requested = join(ownerRoot, ".agents", "skills");
  const info = await lstat(requested).catch(() => undefined);
  const root = await realpath(requested).catch(() => undefined);
  if (!info?.isDirectory() || info.isSymbolicLink() || !root || !within(ownerRoot, root)) return [];
  const found: SkillEntry[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 12 || found.length >= 1000) return;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = join(directory, entry.name);
      const skill = await readSkillDirectory(child, root, source, entry.name);
      if (skill) found.push(skill);
      else await visit(child, depth + 1);
    }
  };
  await visit(root, 0);
  return found;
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
    const assets = [
      ...(skill.hasScripts ? ["scripts/"] : []),
      ...(skill.hasReferences ? ["references/"] : []),
    ];
    const baseNote = skill.baseDir
      ? `; baseDir ${skill.baseDir}${assets.length ? ` [${assets.join(", ")}]` : ""}`
      : "";
    const line = `- ${skill.name}: ${skill.description} (read ${skill.path}${baseNote})`;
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
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinDirectory?: string,
  extensionDirectories: readonly string[] = [],
): Promise<SkillEntry[]> {
  const rawFolders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  const homeRoot = await realpath(homeDirectory).catch(() => undefined);
  const resolvedFolders: Array<{ folder: WorkspaceFolderEntry; root: string }> = [];
  for (const folder of rawFolders) {
    const root = await realpath(folder.path).catch(() => undefined);
    if (root) resolvedFolders.push({ folder, root });
  }
  if (typeof workspaceOrFolders === "string" && resolvedFolders.length === 0) return [];

  const firstWorkspace = resolvedFolders[0]?.root ?? homeRoot ?? process.cwd();
  const baseLearning = learningRoots(firstWorkspace, homeRoot ?? firstWorkspace);
  const [userAuthored, userLearned, pluginSkills, folderProjectGroups] = await Promise.all([
    homeRoot ? Promise.all([
      discoverDirectory(homeRoot, ".vibeharness/skills", "user"),
      discoverAgentSkills(homeRoot, "user"),
    ]).then((groups) => groups.flat()) : Promise.resolve([]),
    homeRoot ? listLearnedSkills(baseLearning.user).catch(() => []) : Promise.resolve([]),
    extensionDirectories.length > 0 ? discoverPluginSkills(extensionDirectories) : Promise.resolve([]),
    Promise.all(resolvedFolders.map(async ({ folder, root }) => {
      const learning = learningRoots(root, homeRoot ?? root);
      const [authored, learned] = await Promise.all([
        Promise.all([
          discoverDirectory(root, ".vibeharness/skills", "project"),
          discoverAgentSkills(root, "project"),
        ]).then((groups) => groups.flat()),
        listLearnedSkills(learning.project).catch(() => []),
      ]);
      return { folder, root, authored, learned };
    })),
  ]);
  const builtin = builtinDirectory
    ? await discoverDirectory(builtinDirectory, ".", "builtin")
    : [];

  const multiFolder = resolvedFolders.length > 1;
  const projectEntries: SkillEntry[] = [];
  for (const { folder, root, authored, learned } of folderProjectGroups) {
    for (const skill of authored) {
      const relPath = projectPath(root, skill.path);
      const relBase = projectPath(root, skill.baseDir ?? dirname(skill.path));
      projectEntries.push({
        ...skill,
        path: multiFolder ? `${folder.alias}/${relPath}` : relPath,
        baseDir: multiFolder ? `${folder.alias}/${relBase}` : relBase,
        source: "project",
        origin: "authored",
      });
    }
    for (const skill of learned) {
      if (skill.status === "retired") continue;
      const relPath = projectPath(root, skill.path);
      projectEntries.push({
        name: skill.name,
        description: skill.description,
        path: multiFolder ? `${folder.alias}/${relPath}` : relPath,
        always: false,
        absolutePath: resolve(skill.path),
        body: skill.body,
        source: "project",
        origin: "learned",
      });
    }
  }

  const entries: SkillEntry[] = [
    ...userAuthored,
    ...pluginSkills,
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
    ...projectEntries,
    ...builtin,
  ];
  const unique = new Map<string, SkillEntry>();
  for (const skill of entries) {
    if (unique.has(skill.name)) continue;
    unique.set(skill.name, skill);
  }
  // Global-first precedence: user & plugin skills beat workspace project skills, then built-ins.
  const sorted = [...unique.values()].sort((left, right) => left.name.localeCompare(right.name, "en"));
  return sorted;
}

/** Discovers skills and renders the bounded index used by workspace instructions. */
export async function loadSkillIndex(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinDirectory?: string,
  extensionDirectories: readonly string[] = [],
): Promise<SkillIndex> {
  return buildSkillIndex(await listSkills(workspaceOrFolders, homeDirectory, builtinDirectory, extensionDirectories));
}

/** Returns names from user-authored skills so generated skills cannot shadow them. */
export async function listAuthoredSkillNames(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
): Promise<Set<string>> {
  const rawFolders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  const homeRoot = await realpath(homeDirectory).catch(() => undefined);
  const resolvedRoots = (await Promise.all(
    rawFolders.map((folder) => realpath(folder.path).catch(() => undefined)),
  )).filter((item): item is string => Boolean(item));
  if (!resolvedRoots.length) return new Set();
  const [projectLists, user] = await Promise.all([
    Promise.all(resolvedRoots.map(async (root) => (await Promise.all([
      discoverDirectory(root, ".vibeharness/skills", "project"),
      discoverAgentSkills(root, "project"),
    ])).flat())),
    homeRoot
      ? Promise.all([
        discoverDirectory(homeRoot, ".vibeharness/skills", "user"),
        discoverAgentSkills(homeRoot, "user"),
      ]).then((groups) => groups.flat())
      : Promise.resolve([]),
  ]);
  return new Set([...projectLists.flat(), ...user].map((skill) => skill.name));
}

/** Canonical roots the read tool may access for user-owned skill files. */
export async function userSkillReadRoots(
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinDirectory?: string,
  extensionDirectories: readonly string[] = [],
): Promise<string[]> {
  const homeRoot = await realpath(homeDirectory).catch(() => undefined);
  const roots: string[] = [];
  if (homeRoot) {
    for (const segments of [
      [".vibeharness", "skills"],
      [".agents", "skills"],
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
  for (const directory of extensionDirectories) {
    const info = await lstat(directory).catch(() => undefined);
    const extensionRoot = await realpath(directory).catch(() => undefined);
    if (info?.isDirectory() && !info.isSymbolicLink() && extensionRoot) roots.push(extensionRoot);
  }
  return roots;
}
