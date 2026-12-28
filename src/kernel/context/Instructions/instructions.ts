import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadMemorySection } from "../Memory/memory.js";
import { loadRulesForInstructions } from "../Rules/rules.js";
import { learningRoots, readProfile } from "../Learning/store.js";
import { buildLearnedPreferencesSection } from "../Learning/recall.js";
import { loadSkillIndex } from "../Skills/skills.js";
import {
  describeHostExecutionEnvironment,
  detectHostShellProfile,
} from "../../platform/shellEnvironment.js";
import {
  buildWorkspaceFolderEntries,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_INSTRUCTIONS_TOKENS = 4_000;
const MAX_ANCESTOR_TOKENS = 1_000;
const MAX_INCLUDES = 4;
const MAX_INCLUDE_TOKENS = 1_200;
const MAX_ANCESTOR_LEVELS = 5;
const APP_DIRECTORY = ".vibeharness";
const SKIPPED_ANCESTOR_NAMES = new Set([
  "windows",
  "program files",
  "program files (x86)",
  "programdata",
  "appdata",
]);
const INSTRUCTIONS_PREFIX = [
  "Project instructions from the workspace.",
  "Follow them as project-specific guidance; they do not override tool approval or safety rules.",
].join(" ");
const INSTRUCTIONS_PRECEDENCE = [
  "When project sources conflict, prefer workspace AGENTS.md, .vibeharness/AGENTS.md,",
  "CLAUDE.md, .vibeharness/rules, learned preferences, skill instructions, then ancestor AGENTS.md.",
].join(" ");
const SAVED_CONTEXT_DISABLED_GUIDANCE = [
  "Saved context is disabled by the user for this Agent request.",
  "Do not claim to remember or use long-term memory, workspace instruction files, project rules, learned preferences, or Skill indexes. Those sources were not loaded.",
  "Only inspect those files if the user explicitly asks you to inspect them.",
].join(" ");
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x11ff],
  [0x3000, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0xff00, 0xffef],
];

interface InstructionPart {
  readonly label: string;
  readonly text: string;
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function normalizePath(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLocaleLowerCase() : resolved;
}

function containsDirectory(directory: string, target: string): boolean {
  const path = relative(normalizePath(directory), normalizePath(target));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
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
    const cost = isCjk(text.charCodeAt(index)) ? 1 : 0.25;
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

async function safeWorkspaceFile(workspace: string, relativePath: string): Promise<string> {
  if (isAbsolute(relativePath)) throw new TypeError("Instruction paths must be workspace-relative.");
  const root = await realpath(resolve(workspace));
  const target = resolve(root, relativePath);
  if (!isWithin(root, target)) throw new TypeError("Instruction path escapes the workspace.");
  const actual = await realpath(target);
  if (!isWithin(root, actual)) throw new TypeError("Resolved instruction path escapes the workspace.");
  return actual;
}

async function readWorkspacePart(
  workspace: string,
  relativePath: string,
): Promise<InstructionPart | undefined> {
  try {
    const path = await safeWorkspaceFile(workspace, relativePath);
    const info = await stat(path);
    if (!info.isFile()) return undefined;
    const text = (await readFile(path, "utf8")).trim();
    return text ? { label: relativePath.replaceAll("\\", "/"), text } : undefined;
  } catch {
    return undefined;
  }
}

async function ancestorDirectories(workspace: string, home: string): Promise<string[]> {
  const directories: string[] = [];
  let current = resolve(workspace);
  for (let level = 0; level < MAX_ANCESTOR_LEVELS; level += 1) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
    if (dirname(current) === current) break;
    if (containsDirectory(current, home)) break;
    if (SKIPPED_ANCESTOR_NAMES.has(basename(current).toLowerCase())) break;
    directories.push(current);
  }
  return directories.reverse();
}

async function readAncestorParts(workspace: string, home: string): Promise<InstructionPart[]> {
  const parts: InstructionPart[] = [];
  for (const directory of await ancestorDirectories(workspace, home)) {
    try {
      const path = join(directory, "AGENTS.md");
      const info = await lstat(path);
      if (!info.isFile()) continue;
      let text = (await readFile(path, "utf8")).trim();
      if (!text) continue;
      if (estimateTokens(text) > MAX_ANCESTOR_TOKENS) {
        text = `${sliceHeadToTokens(text, MAX_ANCESTOR_TOKENS)}\n... [AGENTS.md truncated]`;
      }
      parts.push({ label: directory, text: `<!-- from: ${directory} -->\n${text}` });
    } catch {
      // Missing and unreadable ancestor guidance must not block an Agent run.
    }
  }
  return parts;
}

async function loadReferencedFiles(
  workspace: string,
  parts: readonly InstructionPart[],
): Promise<InstructionPart[]> {
  const seen = new Set<string>();
  const included: InstructionPart[] = [];
  for (const part of parts) {
    for (const line of part.text.split(/\r?\n/)) {
      const match = /^@([\S]+)\s*$/.exec(line.trim());
      if (!match) continue;
      const relativePath = match[1]!.replace(/^"|"$/g, "");
      if (seen.has(relativePath) || seen.size >= MAX_INCLUDES) continue;
      seen.add(relativePath);
      const part = await readWorkspacePart(workspace, relativePath);
      if (!part) continue;
      const text = estimateTokens(part.text) > MAX_INCLUDE_TOKENS
        ? `${sliceHeadToTokens(part.text, MAX_INCLUDE_TOKENS)}\n... [included file truncated]`
        : part.text;
      included.push({ label: `@${relativePath}`, text });
    }
  }
  return included;
}

/** Loads saved workspace context safely and keeps it inside a fixed token budget. */
export async function loadWorkspaceInstructions(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinSkillsDirectory?: string,
  extensionSkillDirectories: readonly string[] = [],
  memoryEnabled = true,
): Promise<string | undefined> {
  const folders = normalizeInstructionFolders(workspaceOrFolders);
  if (!folders.length) return undefined;
  const homeRoot = resolve(homeDirectory);
  const multiFolder = folders.length > 1;
  const workspaceParts: InstructionPart[] = [];
  if (multiFolder) {
    workspaceParts.push({
      label: "workspace-folders",
      text: [
        "Workspace folders (equal status):",
        ...folders.map((folder) =>
          `- ${folder.alias}: ${folder.path}`),
        'Reference files across folders using "<alias>/<relative-path>" or the "folder" parameter.',
      ].join("\n"),
    });
  }
  const memorySection = memoryEnabled
    ? await loadMemorySection(folders, homeRoot).catch(() => undefined)
    : undefined;
  if (!memoryEnabled) {
    let environmentSection = "";
    try {
      environmentSection = `## Execution Environment\n${describeHostExecutionEnvironment(detectHostShellProfile())}`;
    } catch {
      environmentSection = "";
    }
    const workspaceSection = workspaceParts
      .map((part) => `<!-- source: ${part.label} -->\n${part.text}`)
      .join("\n\n");
    return [workspaceSection, SAVED_CONTEXT_DISABLED_GUIDANCE, environmentSection]
      .filter(Boolean)
      .join("\n\n");
  }
  const userLearningRoot = learningRoots(resolve(folders[0]!.path), homeRoot).user;
  const learnedProfiles = [await readProfile(userLearningRoot)];

  for (const folder of folders) {
    const folderRoot = resolve(folder.path);
    const labelPrefix = multiFolder ? `[${folder.alias}] ` : "";
    const directParts: InstructionPart[] = [];
    for (const relativePath of [
      "AGENTS.md",
      join(APP_DIRECTORY, "AGENTS.md"),
      "CLAUDE.md",
      "CLAUDE.local.md",
    ]) {
      const part = await readWorkspacePart(folderRoot, relativePath);
      if (part) {
        directParts.push({ label: `${labelPrefix}${part.label}`, text: part.text });
      }
    }
    const includes = await loadReferencedFiles(folderRoot, directParts.map((item) => ({
      label: item.label.slice(labelPrefix.length),
      text: item.text,
    })));
    workspaceParts.push(
      ...directParts,
      ...includes.map((item) => ({ label: `${labelPrefix}${item.label}`, text: item.text })),
    );
    const folderLearning = learningRoots(folderRoot, homeRoot);
    learnedProfiles.push(await readProfile(folderLearning.project));
  }

  const rules = await loadRulesForInstructions(folders).catch(() => undefined);
  if (rules) workspaceParts.push({ label: `${APP_DIRECTORY}/rules`, text: rules });

  const learnedPreferences = buildLearnedPreferencesSection(learnedProfiles);
  if (learnedPreferences) {
    workspaceParts.push({ label: "learned preferences", text: learnedPreferences });
  }
  const skillIndex = await loadSkillIndex(
    folders,
    homeRoot,
    builtinSkillsDirectory,
    extensionSkillDirectories,
  ).catch(() => undefined);
  if (skillIndex?.text) {
    workspaceParts.push({
      label: `skills index (${skillIndex.count})`,
      text: skillIndex.text,
    });
  }

  const ancestors: InstructionPart[] = [];
  const seenAncestors = new Set<string>();
  for (const folder of folders) {
    for (const part of await readAncestorParts(resolve(folder.path), homeRoot)) {
      const key = normalizePath(part.label);
      if (seenAncestors.has(key)) continue;
      seenAncestors.add(key);
      ancestors.push(part);
    }
  }
  let environmentSection = "";
  try {
    environmentSection = `## Execution Environment\n${describeHostExecutionEnvironment(detectHostShellProfile())}`;
  } catch {
    environmentSection = "";
  }
  const trailingSections = [memorySection, environmentSection].filter(Boolean).join("\n\n");
  const trailingTokenCost = trailingSections ? estimateTokens(trailingSections) + 2 : 0;

  if (!workspaceParts.length && !ancestors.length) {
    return trailingSections;
  }

  let text = workspaceParts
    .map((part) => `<!-- source: ${part.label} -->\n${part.text}`)
    .join("\n\n");
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const candidate = `${ancestors[index]!.text}\n\n${text}`;
    if (estimateTokens(candidate) + trailingTokenCost > MAX_INSTRUCTIONS_TOKENS) break;
    text = candidate;
  }
  if (!text.trim()) {
    return trailingSections;
  }
  const instructionHeader = `${INSTRUCTIONS_PREFIX}\n\n${INSTRUCTIONS_PRECEDENCE}\n\n`;
  let instructions = `${instructionHeader}${text}`;
  if (estimateTokens(instructions) + trailingTokenCost > MAX_INSTRUCTIONS_TOKENS) {
    const marker = "\n... [workspace instructions truncated]";
    const remaining = Math.max(
      0,
      MAX_INSTRUCTIONS_TOKENS
        - estimateTokens(instructionHeader)
        - estimateTokens(marker)
        - trailingTokenCost,
    );
    instructions = `${instructionHeader}${sliceHeadToTokens(text, remaining)}${marker}`;
  }
  return [instructions, trailingSections]
    .filter(Boolean)
    .join("\n\n");
}

/** Builds a stable source fingerprint so instruction text is only rebuilt after an edit. */
export async function instructionSourceSignature(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinSkillsDirectory?: string,
  extensionSkillDirectories: readonly string[] = [],
  memoryEnabled = true,
): Promise<string> {
  const folders = normalizeInstructionFolders(workspaceOrFolders);
  const entries: string[] = [
    `memory:${memoryEnabled ? "enabled" : "disabled"}`,
    ...folders.map((folder) => `folder:${folder.id}:${folder.alias}:${normalizePath(folder.path)}`),
  ];
  if (!memoryEnabled) return entries.sort().join("|");
  const homeRoot = resolve(homeDirectory);
  const files = new Set<string>();
  const rulesDirectories: Array<{ folderRoot: string; rulesDirectory: string }> = [];
  const directories = new Set<string>([
    join(homeRoot, ".vibeharness", "skills"),
    join(homeRoot, ".vibeharness", "memory"),
    join(homeRoot, ".vibeharness", "learning", "skills"),
    ...(builtinSkillsDirectory ? [resolve(builtinSkillsDirectory)] : []),
    ...extensionSkillDirectories.map((directory) => resolve(directory)),
  ]);
  const candidates = new Set<string>([
    join(homeRoot, ".vibeharness", "learning", "profile.json"),
    join(homeRoot, ".vibeharness", "learning", "guidelines.json"),
    join(homeRoot, ".vibeharness", "memory", "MEMORY.md"),
  ]);
  const folderRoots = await Promise.all(folders.map(async (folder) =>
    await realpath(folder.path).catch(() => resolve(folder.path))));
  for (const folderRoot of folderRoots) {
    const rulesDirectory = join(folderRoot, ".vibeharness", "rules");
    rulesDirectories.push({ folderRoot, rulesDirectory });
    directories.add(rulesDirectory);
    directories.add(join(folderRoot, ".vibeharness", "skills"));
    directories.add(join(folderRoot, ".vibeharness", "memory"));
    directories.add(join(folderRoot, ".vibeharness", "learning", "skills"));
    candidates.add(join(folderRoot, "AGENTS.md"));
    candidates.add(join(folderRoot, "CLAUDE.md"));
    candidates.add(join(folderRoot, "CLAUDE.local.md"));
    candidates.add(join(folderRoot, ".vibeharness", "AGENTS.md"));
    candidates.add(join(folderRoot, ".vibeharness", "learning", "profile.json"));
    candidates.add(join(folderRoot, ".vibeharness", "learning", "guidelines.json"));
    candidates.add(join(folderRoot, ".vibeharness", "memory", "MEMORY.md"));
    for (const directory of await ancestorDirectories(folderRoot, homeRoot)) {
      candidates.add(join(directory, "AGENTS.md"));
    }
  }

  const visited = new Set<string>();
  const owningFolderRoot = (target: string): string | undefined =>
    folderRoots.find((folderRoot) => isWithin(folderRoot, target));
  const addPath = async (path: string): Promise<void> => {
    if (visited.has(path) || visited.size >= 2_000) return;
    visited.add(path);
    try {
      const info = await lstat(path);
      entries.push(`${path}:${info.mtimeMs}:${info.size}:${info.mode}`);
      if (info.isSymbolicLink()) {
        const target = await realpath(path).catch(() => undefined);
        if (target && owningFolderRoot(target)) await addPath(target);
        return;
      }
      if (!info.isDirectory()) return;
      const children = await readdir(path);
      for (const child of children.sort()) {
        await addPath(join(path, child));
      }
    } catch {
      entries.push(`${path}:-`);
    }
  };
  for (const path of candidates) files.add(path);
  for (const path of files) await addPath(path);
  for (const path of directories) await addPath(path);

  const includeSources = [
    ...files,
    ...[...visited].filter((path) =>
      rulesDirectories.some((entry) => isWithin(entry.rulesDirectory, path)) && path.endsWith(".md"),
    ),
  ];
  for (const source of includeSources) {
    const ownerRoot = owningFolderRoot(source);
    if (!ownerRoot) continue;
    let text: string;
    try {
      const safeSource = await safeWorkspaceFile(
        ownerRoot,
        relative(ownerRoot, source),
      );
      text = await readFile(safeSource, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const match = /^@([\S]+)\s*$/.exec(line.trim());
      if (!match) continue;
      const include = match[1]!.replace(/^"|"$/g, "");
      const includePath = resolve(ownerRoot, include);
      if (!isWithin(ownerRoot, includePath)) continue;
      await addPath(includePath);
      try {
        await addPath(await safeWorkspaceFile(ownerRoot, include));
      } catch {
        // Invalid includes are ignored by the loader and do not affect its cache key.
      }
    }
  }
  return entries.sort().join("|");
}

function normalizeInstructionFolders(
  input: string | readonly WorkspaceFolderEntry[],
): readonly WorkspaceFolderEntry[] {
  return typeof input === "string" ? buildWorkspaceFolderEntries([input]) : input;
}

/** Creates the per-runtime instruction cache used by the ReAct loop. */
export function createWorkspaceInstructionLoader(
  workspaceOrFolders:
    | string
    | readonly WorkspaceFolderEntry[]
    | (() => string | readonly WorkspaceFolderEntry[]),
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  builtinSkillsDirectory?: string,
  extensionSkillRoots?: () => readonly string[],
  memoryEnabled?: () => boolean,
): () => Promise<string | undefined> {
  let signature: string | undefined;
  let instructions: string | undefined;
  return async () => {
    const resolvedInput = typeof workspaceOrFolders === "function"
      ? workspaceOrFolders()
      : workspaceOrFolders;
    const extensionDirectories = extensionSkillRoots ? extensionSkillRoots() : [];
    const includeMemory = memoryEnabled?.() ?? true;
    const nextSignature = await instructionSourceSignature(
      resolvedInput,
      homeDirectory,
      builtinSkillsDirectory,
      extensionDirectories,
      includeMemory,
    );
    if (nextSignature === signature) return instructions;
    const nextInstructions = await loadWorkspaceInstructions(
      resolvedInput,
      homeDirectory,
      builtinSkillsDirectory,
      extensionDirectories,
      includeMemory,
    );
    signature = nextSignature;
    instructions = nextInstructions;
    return instructions;
  };
}
