import type { Guideline, ProfileFile, UserTrait } from "./types.js";
import { checkLearningContent } from "./guard.js";

export const MAX_RECALL_ITEMS = 3;
export const MAX_RECALL_CHARS = 600;
export const MAX_PROFILE_SECTION_CHARS = 1_200;

export interface RecallContext {
  readonly text: string;
  readonly commands: readonly string[];
  readonly errors: readonly string[];
}

const STATUS_ORDER: Record<string, number> = {
  active: 0,
  tentative: 1,
  retired: 2,
};

export function buildLearnedPreferencesSection(
  profiles: readonly ProfileFile[],
): string | undefined {
  const traits = profiles
    .flatMap((profile) => Array.isArray(profile.traits) ? profile.traits : [])
    .filter((trait) => Boolean(trait)
      && typeof trait === "object"
      && typeof trait.statement === "string"
      && checkLearningContent(trait.statement, "profile") === null
      && trait.status !== "retired")
    .sort((left, right) =>
      (STATUS_ORDER[left.status] ?? 9) - (STATUS_ORDER[right.status] ?? 9))
    .slice(0, 12);
  if (traits.length === 0) return undefined;

  const lines = [
    "## Learned preferences",
    "",
    "These preferences were learned from past sessions. Workspace instructions and project rules take precedence.",
  ];
  let used = lines.join("\n").length;
  for (const trait of traits) {
    const line = `- ${trait.statement}`;
    if (used + line.length > MAX_PROFILE_SECTION_CHARS) {
      lines.push("- ... [more preferences omitted]");
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

export function summarizeTraits(
  traits: readonly UserTrait[],
): Array<{ readonly dimension: string; readonly items: UserTrait[] }> {
  const groups = new Map<string, UserTrait[]>();
  for (const trait of traits) {
    if (trait.status === "retired") continue;
    const group = groups.get(trait.dimension) ?? [];
    group.push(trait);
    groups.set(trait.dimension, group);
  }
  return [...groups.entries()].map(([dimension, items]) => ({ dimension, items }));
}

function globToRegExp(pattern: string): RegExp | undefined {
  const escaped = pattern.trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/\\\\]*")
    .split("\u0000")
    .join(".*");
  if (!escaped) return undefined;
  try {
    return new RegExp(escaped, "i");
  } catch {
    return undefined;
  }
}

function matchesTrigger(guideline: Guideline, context: RecallContext): boolean {
  const trigger = guideline.trigger;
  if (!trigger || typeof trigger !== "object") return false;
  const lowerText = context.text.toLowerCase();
  if (trigger.command) {
    const command = trigger.command.toLowerCase();
    if (context.commands.some((item) => item.toLowerCase().includes(command))) return true;
    if (lowerText.includes(command)) return true;
  }
  if (trigger.error) {
    const error = trigger.error.toLowerCase();
    if (context.errors.some((item) => item.toLowerCase().includes(error))) return true;
    if (lowerText.includes(error)) return true;
  }
  if (trigger.keyword && context.text.includes(trigger.keyword)) return true;
  if (trigger.regex) {
    try {
      if (new RegExp(trigger.regex, "i").test(context.text)) return true;
    } catch {
      // Invalid persisted expressions do not block an Agent turn.
    }
  }
  if (trigger.filePattern) {
    const pattern = globToRegExp(trigger.filePattern);
    const candidates = context.text.match(/[\w./\\-]+\.[A-Za-z0-9]+/g) ?? [];
    if (pattern && candidates.some((candidate) => pattern.test(candidate))) return true;
    const stem = trigger.filePattern.replace(/\*\*?|\//g, "").replace(/^\*/, "");
    if (stem && context.text.includes(stem.replace(/^\./, ""))) return true;
  }
  return false;
}

export function matchGuidelines(
  items: readonly Guideline[],
  context: RecallContext,
): Guideline[] {
  const matched = items
    .filter((item) => Boolean(item)
      && typeof item === "object"
      && typeof item.id === "string"
      && typeof item.text === "string"
      && checkLearningContent(item.text, "guideline") === null
      && Number.isFinite(item.confidence))
    .filter((item) => item.status !== "retired")
    .filter((item) => matchesTrigger(item, context))
    .sort((left, right) => right.confidence - left.confidence);
  const kept: Guideline[] = [];
  let used = 0;
  for (const item of matched) {
    if (kept.length >= MAX_RECALL_ITEMS) break;
    if (used + item.text.length > MAX_RECALL_CHARS) continue;
    kept.push(item);
    used += item.text.length + 2;
  }
  return kept;
}

export function buildRecallNote(guidelines: readonly Guideline[]): string | undefined {
  if (guidelines.length === 0) return undefined;
  return [
    "[learning] Relevant lessons from past sessions (apply unless they conflict with project rules):",
    ...guidelines.map((item) => `- ${item.text}`),
    "Do not narrate this note to the user.",
  ].join("\n");
}
