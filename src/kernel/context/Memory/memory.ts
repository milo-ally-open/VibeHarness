import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeTextAtomic } from "../Persistence/persistence.js";
import {
  buildWorkspaceFolderEntries,
  type WorkspaceFolderEntry,
} from "../../workspace/Folders/workspaceFolders.js";

export type MemoryScope = "user" | "project";
export type MemoryType = "user" | "feedback" | "project" | "reference";

export const MEMORY_TYPES: readonly MemoryType[] = [
  "user",
  "feedback",
  "project",
  "reference",
];
export const MEMORY_INDEX_NAME = "MEMORY.md";

const NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;
export const MEMORY_INDEX_CONTEXT_BUDGET_CHARS = 4_000;
const MEMORY_INDEX_TRUNCATION_NOTICE = "... [memory index truncated]";
const MAX_MEMORY_INDEX_ENTRY_DESCRIPTION_CHARS = 200;

export interface MemoryEntry {
  readonly name: string;
  readonly description: string;
}

export interface MemoryItem extends MemoryEntry {
  readonly created: string | null;
  readonly mtime: string | null;
}

export interface MemoryRecord extends MemoryEntry {
  readonly created: string | null;
  readonly raw: string;
}

export interface MemoryFileFields {
  readonly description: string | null;
  readonly created: string | null;
  readonly type: MemoryType | null;
}

export function isMemoryType(value: unknown): value is MemoryType {
  return typeof value === "string" && MEMORY_TYPES.includes(value as MemoryType);
}

export function isValidMemoryName(name: string): boolean {
  return NAME_PATTERN.test(name) && name.toLowerCase() !== "memory";
}

export function memoryDirectoryFor(
  scope: MemoryScope,
  workspace: string,
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
): string {
  return scope === "user"
    ? join(homeDirectory, ".vibeharness", "memory")
    : join(workspace, ".vibeharness", "memory");
}

export function memoryFilePath(directory: string, name: string): string {
  return join(directory, `${name}.md`);
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export async function resolveMemoryDirectory(
  scope: MemoryScope,
  workspace: string,
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
  create = false,
): Promise<string | null> {
  const root = await realpath(resolve(scope === "user" ? homeDirectory : workspace));
  let directory = root;
  for (const segment of [".vibeharness", "memory"]) {
    const target = join(directory, segment);
    let info = await lstat(target).catch((error: unknown) => {
      if (isMissingPath(error)) return null;
      throw error;
    });
    if (info?.isSymbolicLink()) {
      throw new TypeError("Memory directories cannot be symbolic links.");
    }
    if (!info && !create) return null;
    if (!info) {
      // Another desktop server may create the same memory directory first.
      // Re-check its type and containment below even when it already exists.
      await mkdir(target).catch((error: unknown) => {
        if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) {
          throw error;
        }
      });
      info = await lstat(target);
    }
    if (info.isSymbolicLink()) throw new TypeError("Memory directories cannot be symbolic links.");
    if (!info.isDirectory()) throw new TypeError("Memory path is not a directory.");
    const actual = await realpath(target);
    if (!isWithin(root, actual)) {
      throw new TypeError("Resolved memory directory escapes its storage root.");
    }
    directory = actual;
  }
  return directory;
}

const INDEX_LINE_PATTERNS = [
  /^[-*]\s*\[[^\]]*\]\(([a-z0-9][a-z0-9-]*)\.md\)\s*(?:—\s*(.*))?$/,
  /^[-*]\s*([a-z0-9][a-z0-9-]*)(?:\.md)?\s+—\s+(.*)$/,
];

export function parseMemoryIndexLine(line: string): MemoryEntry | null {
  const trimmed = line.trim();
  for (const pattern of INDEX_LINE_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match) return { name: match[1]!, description: (match[2] ?? "").trim() };
  }
  return null;
}

export function parseMemoryIndex(text: string): MemoryEntry[] {
  return text
    .split(/\r?\n/)
    .map(parseMemoryIndexLine)
    .filter((entry): entry is MemoryEntry => entry !== null);
}

export function renderIndexEntry(entry: MemoryEntry): string {
  const description = entry.description.trim();
  return description
    ? `- [${entry.name}](${entry.name}.md) — ${description}`
    : `- [${entry.name}](${entry.name}.md)`;
}

async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingPath(error)) return null;
    // Treating an unreadable index as empty would overwrite existing memory metadata.
    throw error;
  }
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

export async function listMemories(directory: string): Promise<MemoryEntry[]> {
  const entries: MemoryEntry[] = [];
  const seen = new Set<string>();
  const index = await readTextIfExists(join(directory, MEMORY_INDEX_NAME));
  if (index) {
    for (const entry of parseMemoryIndex(index)) {
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      entries.push(entry);
    }
  }

  let files: string[];
  try {
    files = await readdir(directory);
  } catch {
    return entries;
  }
  for (const file of files.sort()) {
    const lower = file.toLowerCase();
    if (!lower.endsWith(".md") || lower === MEMORY_INDEX_NAME.toLowerCase()) continue;
    const name = file.slice(0, -3);
    if (seen.has(name) || !isValidMemoryName(name)) continue;
    const info = await lstat(memoryFilePath(directory, name)).catch(() => null);
    if (!info?.isFile() || info.isSymbolicLink()) continue;
    seen.add(name);
    entries.push({ name, description: "" });
  }
  return entries;
}

export async function listMemoryItems(directory: string): Promise<MemoryItem[]> {
  const entries = await listMemories(directory);
  const items: MemoryItem[] = [];
  for (const entry of entries) {
    const path = memoryFilePath(directory, entry.name);
    try {
      const [raw, info] = await Promise.all([readFile(path, "utf8"), lstat(path)]);
      if (!info.isFile() || info.isSymbolicLink()) throw new TypeError("Not a regular memory file.");
      const fields = parseMemoryFile(raw);
      items.push({
        ...entry,
        description: fields.description ?? entry.description,
        created: fields.created,
        mtime: info.mtime.toISOString(),
      });
    } catch {
      items.push({ ...entry, created: null, mtime: null });
    }
  }
  return items;
}

export function parseMemoryFile(raw: string): MemoryFileFields {
  const empty: MemoryFileFields = { description: null, created: null, type: null };
  if (!raw.startsWith("---")) return empty;
  const lines = raw.split(/\r?\n/);
  const fields = { ...empty };
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === "---") return fields;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key !== "description" && key !== "created" && key !== "type") continue;
    let value = line.slice(colon + 1).trim();
    const quoted = (value.startsWith("\"") && value.endsWith("\""))
      || (value.startsWith("'") && value.endsWith("'"));
    if (quoted && value.length >= 2) value = value.slice(1, -1);
    if (key === "description") fields.description = value;
    else if (key === "created") fields.created = value;
    else if (isMemoryType(value)) fields.type = value;
  }
  return fields;
}

export async function readMemory(directory: string, name: string): Promise<MemoryRecord | null> {
  if (!isValidMemoryName(name)) return null;
  const path = memoryFilePath(directory, name);
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) return null;
  const raw = await readFile(path, "utf8").catch(() => null);
  if (raw === null) return null;
  const fields = parseMemoryFile(raw);
  return { name, description: fields.description ?? "", created: fields.created, raw };
}

function singleLineDescription(description: string): string {
  return description.replace(/\s+/g, " ").trim().slice(0, 200);
}

async function upsertIndexEntry(
  directory: string,
  name: string,
  description: string,
): Promise<void> {
  const path = join(directory, MEMORY_INDEX_NAME);
  const existing = (await readTextIfExists(path)) ?? "";
  const replacement = renderIndexEntry({ name, description });
  const output: string[] = [];
  let replaced = false;
  for (const line of existing.split(/\r?\n/)) {
    if (parseMemoryIndexLine(line)?.name === name) {
      if (!replaced) output.push(replacement);
      replaced = true;
    } else {
      output.push(line);
    }
  }
  if (!replaced) output.push(replacement);
  await writeTextAtomic(path, `${output.join("\n").replace(/\n+$/, "")}\n`);
}

async function removeIndexEntry(directory: string, name: string): Promise<boolean> {
  const path = join(directory, MEMORY_INDEX_NAME);
  const existing = await readTextIfExists(path);
  if (existing === null) return false;
  const output: string[] = [];
  let removed = false;
  for (const line of existing.split(/\r?\n/)) {
    if (parseMemoryIndexLine(line)?.name === name) removed = true;
    else output.push(line);
  }
  if (!removed) return false;
  await writeTextAtomic(path, `${output.join("\n").replace(/\n+$/, "")}\n`);
  return true;
}

export async function writeMemoryFile(
  directory: string,
  name: string,
  raw: string,
): Promise<void> {
  if (!isValidMemoryName(name)) {
    throw new Error(
      `Invalid memory name "${name}": use lowercase kebab-case (letters, digits, hyphens), up to 64 characters.`,
    );
  }
  const path = memoryFilePath(directory, name);
  const existing = await lstat(path).catch((error: unknown) => {
    if (isMissingPath(error)) return null;
    throw error;
  });
  if (existing?.isSymbolicLink()) {
    throw new TypeError("Memory files cannot be symbolic links.");
  }
  await writeTextAtomic(path, raw.endsWith("\n") ? raw : `${raw}\n`);
  const fields = parseMemoryFile(raw);
  const description = fields.description
    ? singleLineDescription(fields.description)
    : "";
  await upsertIndexEntry(directory, name, description);
}

export async function saveMemory(
  directory: string,
  name: string,
  input: { description: string; content: string; type?: MemoryType },
): Promise<{ existed: boolean }> {
  const existing = await readMemory(directory, name);
  const created = existing?.created ?? new Date().toISOString().slice(0, 10);
  const description = singleLineDescription(input.description);
  const previousType = existing ? parseMemoryFile(existing.raw).type : null;
  const type = input.type ?? previousType;
  const header = ["---"];
  if (description) header.push(`description: ${description}`);
  if (type) header.push(`type: ${type}`);
  header.push(`created: ${created}`, "---", "");
  const body = input.content.replace(/\s+$/, "");
  await writeMemoryFile(directory, name, `${header.join("\n")}${body}\n`);
  return { existed: existing !== null };
}

export async function deleteMemory(directory: string, name: string): Promise<boolean> {
  if (!isValidMemoryName(name)) return false;
  let removed = false;
  try {
    await unlink(memoryFilePath(directory, name));
    removed = true;
  } catch {
    // An index entry may still need cleanup when its fact file was removed by hand.
  }
  const indexChanged = await removeIndexEntry(directory, name);
  return removed || indexChanged;
}

export async function clearMemories(directory: string): Promise<number> {
  const entries = await listMemories(directory);
  for (const entry of entries) {
    try {
      await unlink(memoryFilePath(directory, entry.name));
    } catch (error) {
      if (!isMissingPath(error)) throw error;
    }
  }
  try {
    await unlink(join(directory, MEMORY_INDEX_NAME));
  } catch (error) {
    if (!isMissingPath(error)) throw error;
  }
  return entries.length;
}

const MEMORY_GUIDE = [
  "Long-term memories persist across sessions. Only this index is loaded; read a fact in full with memory_read(scope, name).",
  'Scopes: "user" = cross-project, "project" = this workspace.',
  "Save reusable information with memory_write: user preferences, corrections, project decisions, and external references.",
  "Keep one fact per entry, update rather than duplicate, and remove outdated facts with memory_delete.",
  "Never store secrets, repository facts, or details that only matter to the current task.",
  "All memory indexes share one context budget. User memory and workspace folders are included in order, and earlier entries take priority when space runs out.",
].join(" ");

function renderMemoryContextEntry(entry: MemoryEntry): string {
  const description = entry.description.trim();
  const boundedDescription = description.length > MAX_MEMORY_INDEX_ENTRY_DESCRIPTION_CHARS
    ? `${description.slice(0, MAX_MEMORY_INDEX_ENTRY_DESCRIPTION_CHARS - 1)}…`
    : description;
  return renderIndexEntry({ ...entry, description: boundedDescription });
}

export async function loadMemorySection(
  workspaceOrFolders: string | readonly WorkspaceFolderEntry[],
  homeDirectory = process.env.VIBEHARNESS_HOME?.trim() || homedir(),
): Promise<string> {
  const folders = typeof workspaceOrFolders === "string"
    ? buildWorkspaceFolderEntries([workspaceOrFolders])
    : workspaceOrFolders;
  const multiFolder = folders.length > 1;
  const scopes: Array<{
    readonly scope: MemoryScope;
    readonly workspace: string;
    readonly label: string;
  }> = [
    {
      scope: "user",
      workspace: folders[0]?.path ?? homeDirectory,
      label: "User memory (cross-project)",
    },
    ...folders.map((folder) => ({
      scope: "project" as const,
      workspace: folder.path,
      label: multiFolder
        ? `Project memory (${folder.alias})`
        : "Project memory (this workspace)",
    })),
  ];
  const parts: string[] = [];
  const contentBudget = Math.max(
    0,
    MEMORY_INDEX_CONTEXT_BUDGET_CHARS - MEMORY_INDEX_TRUNCATION_NOTICE.length - 2,
  );
  let usedChars = 0;
  let truncated = false;
  for (const { scope, workspace, label } of scopes) {
    const safeDirectory = await resolveMemoryDirectory(
      scope,
      workspace,
      homeDirectory,
    ).catch(() => null);
    if (!safeDirectory) continue;
    const entries = await listMemories(safeDirectory).catch(() => []);
    if (!entries.length) continue;
    const heading = `### ${label}`;
    const separatorChars = parts.length ? 2 : 0;
    const firstEntry = renderMemoryContextEntry(entries[0]!);
    if (usedChars + separatorChars + heading.length + 1 + firstEntry.length > contentBudget) {
      truncated = true;
      break;
    }

    const sectionLines = [heading];
    let sectionChars = heading.length;
    for (const entry of entries) {
      const line = renderMemoryContextEntry(entry);
      const extraChars = 1 + line.length;
      if (usedChars + separatorChars + sectionChars + extraChars > contentBudget) {
        truncated = true;
        break;
      }
      sectionLines.push(line);
      sectionChars += extraChars;
    }
    parts.push(sectionLines.join("\n"));
    usedChars += separatorChars + sectionChars;
    if (truncated) break;
  }
  if (truncated) parts.push(MEMORY_INDEX_TRUNCATION_NOTICE);
  return [
    "## Memory",
    "",
    MEMORY_GUIDE,
    ...(parts.length ? ["", parts.join("\n\n")] : []),
  ].join("\n");
}
