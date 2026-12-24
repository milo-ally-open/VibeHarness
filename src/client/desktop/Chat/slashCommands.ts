export type SlashCommandSuggestion = {
  readonly name: string;
  readonly description?: string;
  readonly source: string;
  readonly pluginName?: string;
  readonly mode?: "plan" | "goal";
};

export type ComposerMode = "default" | "plan" | "goal";

export type GoalSlashCommand =
  | { readonly action: "open" }
  | { readonly action: "set"; readonly objective: string }
  | { readonly action: "edit"; readonly objective?: string }
  | { readonly action: "pause" | "resume" | "clear" };

export function parseGoalSlashCommand(text: string): GoalSlashCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const rest = match[1]?.trim() ?? "";
  if (!rest) return { action: "open" };
  if (rest === "pause" || rest === "resume" || rest === "clear") return { action: rest };
  if (rest === "edit") return { action: "edit" };
  if (rest.startsWith("edit ")) {
    const objective = rest.slice("edit ".length).trim();
    return objective ? { action: "edit", objective } : { action: "edit" };
  }
  if (rest.startsWith("set ")) {
    const objective = rest.slice("set ".length).trim();
    return objective ? { action: "set", objective } : { action: "open" };
  }
  return { action: "set", objective: rest };
}

export const MODE_SLASH_COMMANDS: readonly SlashCommandSuggestion[] = [
  {
    name: "plan",
    description: "只读调研，并将可执行计划直接写在最终回复中",
    source: "builtin:mode",
    mode: "plan",
  },
  {
    name: "goal",
    description: "声明目标、持续推进工作流并核验完成结果",
    source: "builtin:mode",
    mode: "goal",
  },
];

export function parseModeSlashCommand(text: string): {
  readonly mode: Exclude<ComposerMode, "default">;
  readonly task: string;
} | null {
  const match = /^\/(plan|goal)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return {
    mode: match[1]!.toLowerCase() as "plan" | "goal",
    task: match[2]?.trim() ?? "",
  };
}

/** Keep the composer mode visible while a built-in mode slash command is being typed. */
export function visibleComposerMode(mode: ComposerMode, draft: string): ComposerMode {
  // A command being composed is the user's immediate intent. Prefer it over
  // the mode remembered by the current session so switching `/plan` to
  // `/goal` updates the chip before the command is submitted or selected.
  return parseModeSlashCommand(draft)?.mode ?? mode;
}

export function toggleComposerMode(
  current: ComposerMode,
  requested: Exclude<ComposerMode, "default">,
): ComposerMode {
  return current === requested ? "default" : requested;
}

/** A running turn keeps its session mode; mode changes apply to the next turn. */
export function modeChangesActiveRun(
  requested: ComposerMode,
  activeSessionMode: ComposerMode,
): boolean {
  return requested !== activeSessionMode;
}

export function resolveComposerModeAfterSessionLoad(input: {
  readonly loadedMode: ComposerMode;
  readonly currentMode: ComposerMode;
  readonly modeRevisionAtLoadStart: number;
  readonly currentModeRevision: number;
}): { readonly mode: ComposerMode; readonly persistToLoadedSession: boolean } {
  const preserveCurrentMode = input.currentModeRevision !== input.modeRevisionAtLoadStart;
  return {
    mode: preserveCurrentMode ? input.currentMode : input.loadedMode,
    persistToLoadedSession: preserveCurrentMode,
  };
}

export type SlashSkillSuggestion = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly installed: boolean;
  readonly channel?: "community";
};

export type SlashCommandMatch = {
  readonly start: number;
  readonly caret: number;
  readonly query: string;
};

/**
 * Match a slash command token ending at `caret` when `/` is either at index 0
 * or immediately preceded by whitespace (never directly after non-whitespace).
 */
export function findSlashCommandMatch(
  text: string,
  caret: number = text.length,
): SlashCommandMatch | null {
  const clampedCaret = Math.max(0, Math.min(text.length, caret));
  if (clampedCaret === 0) return null;
  const start = text.lastIndexOf("/", clampedCaret - 1);
  if (start < 0) return null;
  if (start > 0 && !/\s/.test(text[start - 1]!)) return null;
  const query = text.slice(start + 1, clampedCaret);
  if (/\s/.test(query)) return null;
  return {
    start,
    caret: clampedCaret,
    query: query.toLowerCase(),
  };
}

export function findSlashCommandQuery(
  text: string,
  caret: number = text.length,
): string | null {
  return findSlashCommandMatch(text, caret)?.query ?? null;
}

export function replaceSlashCommandMatch(
  text: string,
  match: SlashCommandMatch | null,
  replacement: string,
): { readonly text: string; readonly caret: number } {
  if (!match) {
    if (!replacement) {
      return { text, caret: text.length };
    }
    const separator = text.length > 0 && !/\s$/.test(text) ? " " : "";
    const next = `${text}${separator}${replacement}`;
    return { text: next, caret: next.length };
  }

  const before = text.slice(0, match.start);
  const after = text.slice(match.caret);
  const normalizedReplacement = replacement.endsWith(" ") && /^\s/.test(after)
    ? replacement.slice(0, -1)
    : replacement;
  const next = `${before}${normalizedReplacement}${after}`;
  return {
    text: next,
    caret: before.length + normalizedReplacement.length,
  };
}

export function filterSlashCommands(
  commands: readonly SlashCommandSuggestion[],
  query: string,
): SlashCommandSuggestion[] {
  const needle = query.trim().toLowerCase();
  return commands
    .filter((command) => needle.length === 0
      || command.name.toLowerCase().startsWith(needle)
      || command.description?.toLowerCase().includes(needle)
      || command.pluginName?.toLowerCase().includes(needle))
    .sort((left, right) => {
      const leftGroup = left.mode ? 0 : isPluginCommand(left) ? 2 : 1;
      const rightGroup = right.mode ? 0 : isPluginCommand(right) ? 2 : 1;
      if (leftGroup !== rightGroup) return leftGroup - rightGroup;
      const leftPrefix = left.name.toLowerCase().startsWith(needle) ? 0 : 1;
      const rightPrefix = right.name.toLowerCase().startsWith(needle) ? 0 : 1;
      return leftPrefix - rightPrefix || left.name.localeCompare(right.name);
    })
    .slice(0, 8);
}

export function insertSlashCommand(name: string): string {
  return `/${name} `;
}

export function moveSlashCommandIndex(
  current: number,
  direction: "previous" | "next",
  count: number,
): number {
  if (count <= 0) return 0;
  const normalized = ((Math.trunc(current) % count) + count) % count;
  return direction === "next"
    ? (normalized + 1) % count
    : (normalized - 1 + count) % count;
}

export function filterSlashSkills(
  skills: readonly SlashSkillSuggestion[],
  query: string,
): SlashSkillSuggestion[] {
  const needle = query.trim().toLowerCase();
  return skills
    .filter((skill) => !needle
      || skill.name.toLowerCase().includes(needle)
      || skill.id.toLowerCase().includes(needle)
      || skill.description.toLowerCase().includes(needle))
    .sort((left, right) => Number(right.installed) - Number(left.installed)
      || left.name.localeCompare(right.name));
}

export function encodeSkillReferencePrompt(
  skills: readonly Pick<SlashSkillSuggestion, "id" | "name">[],
  message: string,
): string {
  const references = skills.map((skill) => `【技能引用】${skill.name} · ${skill.id}`);
  return [references.join("\n"), message.trim()].filter(Boolean).join("\n\n");
}

export function parseSkillReferencePrompt(text: string): {
  readonly skills: Array<{ readonly name: string; readonly id: string }>;
  readonly body: string;
} | null {
  const normalized = text.trimStart();
  const blankLine = normalized.indexOf("\n\n");
  if (blankLine < 0) return null;
  const header = normalized.slice(0, blankLine).split("\n");
  const skills = header.map((line) => {
    const match = /^【技能引用】(.+?) · ([^\n·]+)$/.exec(line);
    return match
      ? { name: match[1]!.trim(), id: match[2]!.trim() }
      : null;
  });
  if (!skills.length || skills.some((skill) => skill === null)) return null;
  return {
    skills: skills as Array<{ readonly name: string; readonly id: string }>,
    body: normalized.slice(blankLine + 2).trim(),
  };
}

export function isPluginCommand(
  command: SlashCommandSuggestion,
): boolean {
  return command.source.startsWith("plugin:");
}

export function encodePluginCommandPrompt(
  command: SlashCommandSuggestion,
  argumentsText: string,
): string {
  const pluginId = command.source.slice("plugin:".length);
  const header = `【插件命令】${command.pluginName ?? pluginId} · ${pluginId} · ${command.name}`;
  const commandText = `/${command.name}${argumentsText ? ` ${argumentsText}` : ""}`;
  return `${header}\n\n${commandText}`;
}

export function encodeTypedPluginCommand(
  text: string,
  commands: readonly SlashCommandSuggestion[],
): string {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return text;
  const command = commands.find((item) =>
    item.name === match[1] && isPluginCommand(item),
  );
  return command
    ? encodePluginCommandPrompt(command, match[2]?.trim() ?? "")
    : text;
}

export function parsePluginCommandPrompt(text: string): {
  readonly label: string;
  readonly pluginId: string;
  readonly command: string;
  readonly body: string;
} | null {
  const match = /^【插件命令】([^·\n]+)·\s*([^·\n]+)·\s*([^\n]+)\n+([\s\S]*)$/
    .exec(text.trim());
  if (!match) return null;
  return {
    label: match[1]!.trim(),
    pluginId: match[2]!.trim(),
    command: match[3]!.trim(),
    body: match[4]!,
  };
}
