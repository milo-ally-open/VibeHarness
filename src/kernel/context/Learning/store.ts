/**
 * Durable storage for learned adaptations and turn outcomes.
 *
 * Project data lives under `<workspace>/.vibeharness/learning/`; user data
 * lives under `~/.vibeharness/learning/`. Adaptations are plain Markdown or
 * JSON, never executable tools, hooks, or workflows. Reads degrade to empty
 * values so a learning-store failure cannot block a conversation.
 */
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from "../Persistence/persistence.js";
import {
  assertPathInside,
  checkLearningContent,
  clipText,
  isValidLearningName,
  looksLikeLossyUpdate,
} from "./guard.js";
import {
  DEFAULT_DAILY_CALL_BUDGET,
  MAX_OUTCOME_RECORDS,
  PROMOTE_HELPED,
  RETIRE_HURT,
  adaptationId,
  isRetiredStatus,
  type GuidelineTrigger,
  type GuidelinesFile,
  type JournalEntry,
  type LedgerEntry,
  type LedgerFile,
  type LearningKind,
  type LearningOp,
  type LearningScope,
  type LearningStateFile,
  type LearningStatus,
  type ProfileFile,
  type TraitDimension,
  type TurnOutcomeRecord,
} from "./types.js";

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const PROFILE_FILE = "profile.json";
const GUIDELINES_FILE = "guidelines.json";
const LEDGER_FILE = "ledger.json";
const JOURNAL_FILE = "journal.jsonl";
const OUTCOMES_FILE = "outcomes.jsonl";
const STATE_FILE = "state.json";
const SKILLS_DIR = "skills";
const PROPOSALS_DIR = "proposals";
const HISTORY_DIR = "history";

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function storagePath(
  root: string,
  relativePath: string,
  createParents = false,
): Promise<string> {
  const absoluteRoot = path.resolve(root);
  const target = path.resolve(absoluteRoot, relativePath);
  assertPathInside(absoluteRoot, target);

  const anchor = path.resolve(absoluteRoot, "..", "..");
  const rootSegments = path.relative(anchor, absoluteRoot).split(path.sep);
  const expected = [".vibeharness", "learning"];
  if (rootSegments.length !== expected.length || rootSegments.some((segment, index) =>
    segment.toLowerCase() !== expected[index],
  )) {
    throw new TypeError("Learning root must be inside a .vibeharness/learning directory.");
  }

  const realAnchor = await fs.realpath(anchor);
  const directories = [
    ...rootSegments,
    ...path.relative(absoluteRoot, path.dirname(target)).split(path.sep).filter(Boolean),
  ];
  let current = realAnchor;
  for (let index = 0; index < directories.length; index += 1) {
    const directory = path.join(current, directories[index]!);
    let info = await fs.lstat(directory).catch((error: unknown) => {
      if (isMissingPath(error)) return null;
      throw error;
    });
    if (!info && !createParents) {
      return path.join(directory, ...directories.slice(index + 1), path.basename(target));
    }
    if (!info) {
      await fs.mkdir(directory);
      info = await fs.lstat(directory);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new TypeError("Learning storage directories cannot be symlinks or files.");
    }
    const actual = await fs.realpath(directory);
    if (!isWithin(realAnchor, actual)) {
      throw new TypeError("Learning storage path escapes its selected root.");
    }
    current = actual;
  }

  const file = path.join(current, path.basename(target));
  const info = await fs.lstat(file).catch((error: unknown) => {
    if (isMissingPath(error)) return null;
    throw error;
  });
  if (info?.isSymbolicLink()) {
    throw new TypeError("Learning files cannot be symbolic links.");
  }
  return file;
}

interface SkillFrontmatter {
  readonly meta: Record<string, string>;
  readonly body: string;
}

function parseSkillFrontmatter(text: string): SkillFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    meta[key] = value;
  }
  return { meta, body: text.slice(match[0].length).replace(/^\r?\n/, "") };
}

/** Return the user-wide or workspace-local learning root. */
export function learningRootFor(
  scope: LearningScope,
  workspace: string,
  homeDir?: string,
): string {
  if (scope === "user") {
    return path.join(homeDir ?? (process.env.VIBEHARNESS_HOME?.trim() || os.homedir()), ".vibeharness", "learning");
  }
  return path.join(workspace, ".vibeharness", "learning");
}

/** Return both learning roots for a workspace. */
export function learningRoots(
  workspace: string,
  homeDir?: string,
): Record<LearningScope, string> {
  return {
    user: learningRootFor("user", workspace, homeDir),
    project: learningRootFor("project", workspace, homeDir),
  };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Normalize prose before comparing equivalent learning statements. */
function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s`"'“”‘’、，。；：！？,.;:!?()[\]{}]+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// User profile
// ---------------------------------------------------------------------------

/** Use a factory so callers never share mutable profile arrays across scopes. */
function emptyProfile(): ProfileFile {
  return { version: 1, traits: [], updatedAt: "" };
}

export async function readProfile(root: string): Promise<ProfileFile> {
  const file = await storagePath(root, PROFILE_FILE).catch(() => undefined);
  if (!file) return emptyProfile();
  const parsed = await readJsonFile<ProfileFile>(file).catch(() => undefined);
  if (!parsed || !Array.isArray(parsed.traits)) return emptyProfile();
  return { version: 1, traits: parsed.traits, updatedAt: parsed.updatedAt ?? "" };
}

export async function writeProfile(root: string, profile: ProfileFile): Promise<void> {
  const file = await storagePath(root, PROFILE_FILE, true);
  await writeJsonAtomic(
    file,
    { ...profile, version: 1, updatedAt: new Date().toISOString() },
    { pretty: true },
  );
}

/** Merge matching traits and preserve unrelated dimensions. */
export async function mergeTraits(
  root: string,
  incoming: Array<{ dimension: TraitDimension; statement: string; userStated?: boolean; evidence?: string }>,
): Promise<{ added: string[]; updated: string[] }> {
  const profile = await readProfile(root);
  const added: string[] = [];
  const updated: string[] = [];
  for (const item of incoming) {
    const statement = clipText(item.statement, 200);
    if (!statement) continue;
    const key = normalizeKey(statement);
    const existing = profile.traits.find(
      (trait) => trait.dimension === item.dimension && normalizeKey(trait.statement) === key,
    );
    if (existing) {
      existing.confidence = Math.min(0.95, existing.confidence + 0.1);
      existing.lastConfirmed = today();
      if (item.userStated) {
        existing.userStated = true;
        existing.confidence = 0.95;
      }
      if (item.evidence && !existing.evidence.includes(item.evidence)) {
        existing.evidence.push(item.evidence);
        if (existing.evidence.length > 6) existing.evidence.shift();
      }
      if (existing.status === "tentative" && existing.confidence >= 0.7) existing.status = "active";
      updated.push(statement);
      continue;
    }
    profile.traits.push({
      dimension: item.dimension,
      statement,
      confidence: item.userStated ? 0.95 : 0.4,
      evidence: item.evidence ? [item.evidence] : [],
      lastConfirmed: today(),
      status: item.userStated ? "active" : "tentative",
      ...(item.userStated ? { userStated: true } : {}),
    });
    added.push(statement);
  }
  if (added.length || updated.length) await writeProfile(root, profile);
  return { added, updated };
}

// ---------------------------------------------------------------------------
// Triggered guidelines
// ---------------------------------------------------------------------------

function emptyGuidelines(): GuidelinesFile {
  return { version: 1, items: [], updatedAt: "" };
}

export async function readGuidelines(root: string): Promise<GuidelinesFile> {
  const file = await storagePath(root, GUIDELINES_FILE).catch(() => undefined);
  if (!file) return emptyGuidelines();
  const parsed = await readJsonFile<GuidelinesFile>(file).catch(
    () => undefined,
  );
  if (!parsed || !Array.isArray(parsed.items)) return emptyGuidelines();
  return { version: 1, items: parsed.items, updatedAt: parsed.updatedAt ?? "" };
}

export async function writeGuidelines(root: string, file: GuidelinesFile): Promise<void> {
  const target = await storagePath(root, GUIDELINES_FILE, true);
  await writeJsonAtomic(
    target,
    { ...file, version: 1, updatedAt: new Date().toISOString() },
    { pretty: true },
  );
}

/** Hash normalized text so rewritten guidelines retain their ledger identity. */
function hashId(text: string): string {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash << 5) - hash + text.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash).toString(36).padStart(6, "0").slice(0, 8);
}

export function guidelineId(text: string): string {
  return hashId(normalizeKey(text));
}

export async function mergeGuidelines(
  root: string,
  incoming: Array<{ id?: string; text: string; trigger: GuidelineTrigger }>,
): Promise<{ added: string[]; updated: string[] }> {
  const file = await readGuidelines(root);
  const added: string[] = [];
  const updated: string[] = [];
  for (const item of incoming) {
    const text = clipText(item.text, 300);
    if (!text) continue;
    const key = normalizeKey(text);
    const existing = file.items.find(
      (entry) => (item.id && entry.id === item.id) || normalizeKey(entry.text) === key,
    );
    if (existing) {
      existing.text = text;
      existing.trigger = item.trigger;
      existing.confidence = Math.min(0.95, existing.confidence + 0.1);
      // Re-observed retired guidance returns to tentative for another evaluation.
      if (existing.status === "retired") existing.status = "tentative";
      updated.push(text);
      continue;
    }
    file.items.push({
      id: item.id || guidelineId(text),
      text,
      trigger: item.trigger,
      status: "tentative",
      confidence: 0.4,
      created: today(),
    });
    added.push(text);
  }
  if (added.length || updated.length) await writeGuidelines(root, file);
  return { added, updated };
}

// ---------------------------------------------------------------------------
// Learned skills
// ---------------------------------------------------------------------------

export type LearnedSkill = {
  name: string;
  description: string;
  status: LearningStatus;
  created: string;
  revision: number;
  evidence: number;
  /** Body without frontmatter. */
  body: string;
  path: string;
};

/** Skip malformed entries so one bad file cannot disable the learning store. */
export async function listLearnedSkills(root: string): Promise<LearnedSkill[]> {
  const dir = await storagePath(root, SKILLS_DIR).catch(() => undefined);
  if (!dir) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const skills: LearnedSkill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidLearningName(entry.name)) continue;
    try {
      const file = await storagePath(root, path.join(SKILLS_DIR, entry.name, "SKILL.md"));
      const raw = await fs.readFile(file, "utf8");
      const { meta, body } = parseSkillFrontmatter(raw);
      if (!meta.description) continue; // Skills without descriptions cannot be indexed.
      skills.push({
        name: meta.name || entry.name,
        description: meta.description,
        status: (meta.status as LearningStatus) || "tentative",
        created: meta.created ?? "",
        revision: Number(meta.revision ?? "1") || 1,
        evidence: Number(meta.evidence ?? "1") || 1,
        body,
        path: file,
      });
    } catch {
      continue;
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export async function readLearnedSkill(root: string, name: string): Promise<LearnedSkill | null> {
  if (!isValidLearningName(name)) return null;
  try {
    const file = await storagePath(root, path.join(SKILLS_DIR, name, "SKILL.md"));
    const raw = await fs.readFile(file, "utf8");
    const { meta, body } = parseSkillFrontmatter(raw);
    return {
      name: meta.name || name,
      description: meta.description ?? "",
      status: (meta.status as LearningStatus) || "tentative",
      created: meta.created ?? "",
      revision: Number(meta.revision ?? "1") || 1,
      evidence: Number(meta.evidence ?? "1") || 1,
      body,
      path: file,
    };
  } catch {
    return null;
  }
}

/** Save the previous raw file before replacing a learned artifact. */
async function snapshot(
  root: string,
  kind: LearningKind,
  name: string,
  revision: number,
  text: string,
): Promise<string> {
  const id = `${revision}`;
  const file = await storagePath(root, path.join(HISTORY_DIR, kind, name, `${id}.md`), true);
  await writeTextAtomic(file, text);
  return id;
}

function renderSkillFile(input: {
  name: string;
  description: string;
  status: LearningStatus;
  created: string;
  revision: number;
  evidence: number;
  body: string;
}): string {
  const lines = [
    "---",
    `name: ${input.name}`,
    `description: ${input.description.replace(/\s+/g, " ").trim()}`,
    "origin: learned",
    `status: ${input.status}`,
    `created: ${input.created}`,
    `revision: ${input.revision}`,
    `evidence: ${input.evidence}`,
    "---",
    "",
    input.body.replace(/\s+$/, ""),
  ];
  return `${lines.join("\n")}\n`;
}

export type WriteSkillResult =
  | { written: true; snapshotId?: string; revision: number }
  | { written: false; reason: string };

/** Write or update a skill while preserving its creation date and revision history. */
export async function writeLearnedSkill(
  root: string,
  input: {
    name: string;
    description: string;
    content: string;
    scope: LearningScope;
    actor: "learner" | "model";
  },
): Promise<WriteSkillResult> {
  if (!isValidLearningName(input.name)) return { written: false, reason: "invalid name" };
  const description = clipText(input.description, 200);
  if (!description) return { written: false, reason: "missing description" };
  const contentError = checkLearningContent(input.content, "skill");
  if (contentError) return { written: false, reason: contentError };

  const existing = await readLearnedSkill(root, input.name);
  if (existing && isRetiredStatus(existing.status)) {
    // Only the user may reactivate a retired skill through the settings surface.
    return { written: false, reason: "skill is retired; ask the user to reactivate it" };
  }
  if (existing && looksLikeLossyUpdate(existing.body, input.content)) {
    await appendJournal(root, {
      action: "reject",
      scope: input.scope,
      kind: "skill",
      name: input.name,
      revision: existing.revision,
      actor: input.actor,
      reason: "lossy update: shorter content dropped command flags",
    }).catch(() => undefined);
    return { written: false, reason: "lossy update dropped command flags" };
  }

  const revision = (existing?.revision ?? 0) + 1;
  let snapshotId: string | undefined;
  if (existing) {
    const existingFile = await storagePath(
      root,
      path.join(SKILLS_DIR, input.name, "SKILL.md"),
    );
    const raw = await fs.readFile(existingFile, "utf8").catch(() => null);
    if (raw) snapshotId = await snapshot(root, "skill", input.name, existing.revision, raw);
  }
  const text = renderSkillFile({
    name: input.name,
    description,
    status: existing?.status ?? "tentative",
    created: existing?.created || today(),
    revision,
    evidence: (existing?.evidence ?? 0) + 1,
    body: input.content,
  });
  const file = await storagePath(
    root,
    path.join(SKILLS_DIR, input.name, "SKILL.md"),
    true,
  );
  await writeTextAtomic(file, text);
  return { written: true, revision, ...(snapshotId ? { snapshotId } : {}) };
}

/** Retire a skill in place so it remains available for review or user reactivation. */
export async function setSkillStatus(
  root: string,
  name: string,
  status: LearningStatus,
): Promise<boolean> {
  const skill = await readLearnedSkill(root, name);
  if (!skill) return false;
  const text = renderSkillFile({
    name: skill.name,
    description: skill.description,
    status,
    created: skill.created,
    revision: skill.revision,
    evidence: skill.evidence,
    body: skill.body,
  });
  const file = await storagePath(root, path.join(SKILLS_DIR, name, "SKILL.md"), true);
  await writeTextAtomic(file, text);
  return true;
}

/** Restore the previous raw revision from history. */
export async function rollbackSkill(root: string, name: string): Promise<boolean> {
  const skill = await readLearnedSkill(root, name);
  if (!skill || skill.revision <= 1) return false;
  const previous = await storagePath(
    root,
    path.join(HISTORY_DIR, "skill", name, `${skill.revision - 1}.md`),
  );
  const raw = await fs.readFile(previous, "utf8").catch(() => null);
  if (!raw) return false;
  const file = await storagePath(root, path.join(SKILLS_DIR, name, "SKILL.md"), true);
  await writeTextAtomic(file, raw);
  return true;
}

/** Delete a learned skill after an explicit user action. */
export async function deleteLearnedSkill(root: string, name: string): Promise<boolean> {
  if (!isValidLearningName(name)) return false;
  if (!await readLearnedSkill(root, name)) return false;
  const dir = await storagePath(root, path.join(SKILLS_DIR, name));
  const history = await storagePath(root, path.join(HISTORY_DIR, "skill", name));
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(history, { recursive: true, force: true });
  return true;
}

/** Remove only known learning artifacts; leave unrelated user files untouched. */
export async function clearLearningRoot(root: string): Promise<void> {
  const entries = [
    PROFILE_FILE,
    GUIDELINES_FILE,
    LEDGER_FILE,
    JOURNAL_FILE,
    OUTCOMES_FILE,
    STATE_FILE,
    SKILLS_DIR,
    PROPOSALS_DIR,
    HISTORY_DIR,
  ];
  for (const entry of entries) {
    const target = await storagePath(root, entry);
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Inert proposals
// ---------------------------------------------------------------------------

export async function writeProposal(root: string, name: string, content: string): Promise<boolean> {
  if (!isValidLearningName(name)) return false;
  const text = clipText(content, 4_000);
  if (!text) return false;
  const file = await storagePath(root, path.join(PROPOSALS_DIR, `${name}.md`), true);
  await writeTextAtomic(file, `${text}\n`);
  return true;
}

// ---------------------------------------------------------------------------
// Effect ledger
// ---------------------------------------------------------------------------

function emptyLedger(): LedgerFile {
  return { version: 1, updatedAt: "", perAdaptation: {}, dailyCalls: { date: "", count: 0 } };
}

export async function readLedger(root: string): Promise<LedgerFile> {
  const file = await storagePath(root, LEDGER_FILE).catch(() => undefined);
  if (!file) return emptyLedger();
  const parsed = await readJsonFile<LedgerFile>(file).catch(() => undefined);
  if (!parsed || typeof parsed.perAdaptation !== "object") return emptyLedger();
  return {
    version: 1,
    updatedAt: parsed.updatedAt ?? "",
    perAdaptation: parsed.perAdaptation ?? {},
    dailyCalls: parsed.dailyCalls ?? { date: "", count: 0 },
  };
}

export async function writeLedger(root: string, ledger: LedgerFile): Promise<void> {
  const file = await storagePath(root, LEDGER_FILE, true);
  await writeJsonAtomic(
    file,
    { ...ledger, version: 1, updatedAt: new Date().toISOString() },
    { pretty: true },
  );
}

function emptyEntry(): LedgerEntry {
  return { helped: 0, hurt: 0, applied: 0, status: "tentative", revision: 1, lastOutcomeAt: "" };
}

/** Attribute a recall outcome and promote or retire adaptations at fixed thresholds. */
export async function recordEffect(
  root: string,
  ids: string[],
  effect: "helped" | "hurt",
): Promise<{ promoted: string[]; retired: string[] }> {
  const promoted: string[] = [];
  const retired: string[] = [];
  if (!ids.length) return { promoted, retired };
  const ledger = await readLedger(root);
  const now = new Date().toISOString();
  for (const id of ids) {
    const entry = ledger.perAdaptation[id] ?? emptyEntry();
    entry.applied += 1;
    entry.lastOutcomeAt = now;
    if (effect === "helped") {
      entry.helped += 1;
      if (entry.status !== "retired" && entry.helped >= PROMOTE_HELPED && entry.hurt === 0) {
        entry.status = "active";
        promoted.push(id);
      }
    } else {
      entry.hurt += 1;
      if (entry.status !== "retired" && entry.hurt >= RETIRE_HURT) {
        entry.status = "retired";
        retired.push(id);
      }
    }
    ledger.perAdaptation[id] = entry;
  }
  await writeLedger(root, ledger);
  for (const id of promoted) await syncSkillStatus(root, id, "active");
  for (const id of retired) await syncSkillStatus(root, id, "retired");
  return { promoted, retired };
}

/** Project skill ledger status back into frontmatter; ignore non-skill entries. */
async function syncSkillStatus(
  root: string,
  id: string,
  status: LearningStatus,
): Promise<void> {
  const parts = id.split(":");
  if (parts.length < 3 || parts[1] !== "skill") return;
  const name = parts.slice(2).join(":");
  await setSkillStatus(root, name, status).catch(() => undefined);
}

/** Record a recall whose outcome could not be attributed. */
export async function recordApplied(root: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const ledger = await readLedger(root);
  for (const id of ids) {
    const entry = ledger.perAdaptation[id] ?? emptyEntry();
    entry.applied += 1;
    ledger.perAdaptation[id] = entry;
  }
  await writeLedger(root, ledger);
}

/** Enforce a daily model-call budget across process restarts. */
export async function consumeDailyBudget(
  root: string,
  budget = DEFAULT_DAILY_CALL_BUDGET,
): Promise<boolean> {
  if (!Number.isFinite(budget) || budget <= 0) return true; // Non-positive means unlimited.
  const ledger = await readLedger(root);
  const day = today();
  if (ledger.dailyCalls.date !== day) ledger.dailyCalls = { date: day, count: 0 };
  if (ledger.dailyCalls.count >= budget) return false;
  ledger.dailyCalls.count += 1;
  await writeLedger(root, ledger);
  return true;
}

/** Collect retired skill names across both scopes. */
export async function listRetiredSkillNames(
  workspace: string,
  homeDir?: string,
): Promise<Set<string>> {
  const retired = new Set<string>();
  const roots = learningRoots(workspace, homeDir);
  for (const scope of ["user", "project"] as const) {
    const skills = await listLearnedSkills(roots[scope]).catch(() => []);
    for (const skill of skills) {
      if (isRetiredStatus(skill.status)) retired.add(skill.name);
    }
    const ledger = await readLedger(roots[scope]).catch(() => emptyLedger());
    for (const [id, entry] of Object.entries(ledger.perAdaptation)) {
      if (!isRetiredStatus(entry.status)) continue;
      const parts = id.split(":");
      if (parts[1] === "skill" && parts[2]) retired.add(parts.slice(2).join(":"));
    }
  }
  return retired;
}

// ---------------------------------------------------------------------------
// journal.jsonl
// ---------------------------------------------------------------------------

export async function appendJournal(
  root: string,
  entry: Omit<JournalEntry, "id" | "ts">,
): Promise<void> {
  const file = await storagePath(root, JOURNAL_FILE, true);
  const record: JournalEntry = { id: randomUUID().slice(0, 8), ts: new Date().toISOString(), ...entry };
  await fs.appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
}

export async function readJournal(root: string, limit = 100): Promise<JournalEntry[]> {
  try {
    const file = await storagePath(root, JOURNAL_FILE);
    const text = await fs.readFile(file, "utf8");
    const lines = text.split("\n").filter((line) => line.trim());
    return lines
      .slice(-limit)
      .map((line) => {
        try {
          return JSON.parse(line) as JournalEntry;
        } catch {
          return null;
        }
      })
      .filter((entry): entry is JournalEntry => entry !== null)
      .reverse();
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// outcomes.jsonl
// ---------------------------------------------------------------------------

export async function appendOutcome(root: string, record: TurnOutcomeRecord): Promise<void> {
  const file = await storagePath(root, OUTCOMES_FILE, true);
  const existing = await readOutcomes(root, MAX_OUTCOME_RECORDS * 2);
  existing.push(record);
  const kept = existing.slice(-MAX_OUTCOME_RECORDS);
  await writeTextAtomic(file, `${kept.map((item) => JSON.stringify(item)).join("\n")}\n`);
}

export async function readOutcomes(root: string, limit = MAX_OUTCOME_RECORDS): Promise<TurnOutcomeRecord[]> {
  try {
    const file = await storagePath(root, OUTCOMES_FILE);
    const text = await fs.readFile(file, "utf8");
    const records = text
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line) as TurnOutcomeRecord;
        } catch {
          return null;
        }
      })
      .filter((record): record is TurnOutcomeRecord => record !== null);
    return records.slice(-limit);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// state.json
// ---------------------------------------------------------------------------

export async function readState(root: string): Promise<LearningStateFile> {
  const file = await storagePath(root, STATE_FILE).catch(() => undefined);
  if (!file) return { version: 1, lastIdleAt: 0, watermarks: {} };
  const parsed = await readJsonFile<LearningStateFile>(file).catch(
    () => undefined,
  );
  if (!parsed || typeof parsed.watermarks !== "object") {
    return { version: 1, lastIdleAt: 0, watermarks: {} };
  }
  return { version: 1, lastIdleAt: parsed.lastIdleAt ?? 0, watermarks: parsed.watermarks ?? {} };
}

export async function writeState(root: string, state: LearningStateFile): Promise<void> {
  const file = await storagePath(root, STATE_FILE, true);
  await writeJsonAtomic(file, { ...state, version: 1 }, { pretty: true });
}

// ---------------------------------------------------------------------------
// Applying learning operations
// ---------------------------------------------------------------------------

export type ApplyContext = {
  workspace: string;
  homeDir?: string;
  maxSkills: number;
  actor: "learner" | "model";
  /** Handwritten skills take precedence over learned skills with the same name. */
  handwrittenSkills?: Set<string>;
  /** Bounded turn evidence attached to profile traits. */
  evidence?: string;
};

export type ApplyResult = {
  applied: string[];
  rejected: Array<{ id: string; reason: string }>;
};

/** Apply each operation independently so one invalid result does not discard the batch. */
export async function applyLearningOps(
  ops: LearningOp[],
  context: ApplyContext,
): Promise<ApplyResult> {
  const result: ApplyResult = { applied: [], rejected: [] };
  const roots = learningRoots(context.workspace, context.homeDir);
  const handwritten = context.handwrittenSkills ?? new Set<string>();

  for (const op of ops) {
    const root = roots[op.scope];
    try {
      switch (op.op) {
        case "profile": {
          const merged = await mergeTraits(root, [
            {
              dimension: op.dimension,
              statement: op.statement,
              ...(op.userStated ? { userStated: true } : {}),
              ...(context.evidence ? { evidence: context.evidence } : {}),
            },
          ]);
          if (merged.added.length || merged.updated.length) {
            result.applied.push(`${op.scope}:profile:${merged.added[0] ?? merged.updated[0]}`);
          }
          break;
        }
        case "guideline": {
          const merged = await mergeGuidelines(root, [
            {
              ...(op.id ? { id: op.id } : {}),
              text: op.text,
              trigger: op.trigger,
            },
          ]);
          if (merged.added.length || merged.updated.length) {
            const text = merged.added[0] ?? merged.updated[0];
            if (text !== undefined) {
              result.applied.push(adaptationId(op.scope, "guideline", guidelineId(text)));
            }
          }
          break;
        }
        case "skill": {
          if (handwritten.has(op.name)) {
            result.rejected.push({
              id: adaptationId(op.scope, "skill", op.name),
              reason: "name collides with a handwritten skill",
            });
            break;
          }
          const skills = await listLearnedSkills(root);
          const isNew = !skills.some((skill) => skill.name === op.name);
          if (isNew && skills.length >= context.maxSkills) {
            const target = op.replaces;
            if (!target) {
              result.rejected.push({
                id: adaptationId(op.scope, "skill", op.name),
                reason: `at capacity (${skills.length}/${context.maxSkills}); set "replaces" to retire an old skill`,
              });
              break;
            }
            const victim = skills.find((skill) => skill.name === target);
            if (!victim) {
              result.rejected.push({
                id: adaptationId(op.scope, "skill", op.name),
                reason: `replaces target "${target}" not found`,
              });
              break;
            }
            // Do not let the learner replace a skill with demonstrated value.
            const ledger = await readLedger(root);
            const stats = ledger.perAdaptation[adaptationId(op.scope, "skill", target)];
            const expendable = victim.status !== "active" && (!stats || stats.helped === 0);
            if (!expendable) {
              result.rejected.push({
                id: adaptationId(op.scope, "skill", op.name),
                reason: `replaces target "${target}" has proven value; cannot retire it automatically`,
              });
              break;
            }
            await setSkillStatus(root, target, "retired");
            await appendJournal(root, {
              action: "retire",
              scope: op.scope,
              kind: "skill",
              name: target,
              revision: victim.revision,
              actor: context.actor,
              reason: `replaced by ${op.name} at capacity`,
            });
          }
          const written = await writeLearnedSkill(root, {
            name: op.name,
            description: op.description,
            content: op.content,
            scope: op.scope,
            actor: context.actor,
          });
          if (!written.written) {
            result.rejected.push({ id: adaptationId(op.scope, "skill", op.name), reason: written.reason });
            break;
          }
          await appendJournal(root, {
            action: "apply",
            scope: op.scope,
            kind: "skill",
            name: op.name,
            revision: written.revision,
            ...(written.snapshotId ? { snapshotId: written.snapshotId } : {}),
            actor: context.actor,
            ...(op.reason ? { reason: op.reason } : {}),
          });
          result.applied.push(adaptationId(op.scope, "skill", op.name));
          break;
        }
        case "proposal": {
          const ok = await writeProposal(root, op.name, op.content);
          if (!ok) {
            result.rejected.push({
              id: adaptationId(op.scope, "proposal", op.name),
              reason: "invalid name or empty content",
            });
            break;
          }
          await appendJournal(root, {
            action: "apply",
            scope: op.scope,
            kind: "proposal",
            name: op.name,
            revision: 1,
            actor: context.actor,
            ...(op.reason ? { reason: op.reason } : {}),
          });
          result.applied.push(adaptationId(op.scope, "proposal", op.name));
          break;
        }
        default:
          break;
      }
    } catch (error) {
      result.rejected.push({
        id: `${op.scope}:${op.op}`,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}
