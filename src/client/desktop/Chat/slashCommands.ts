export type SlashCommandSuggestion = {
  readonly name: string;
  readonly description?: string;
  readonly source: string;
  readonly pluginName?: string;
  readonly mode?: "plan" | "goal" | "learn";
};

export type ComposerMode = "default" | "plan" | "goal" | "learn";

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
  {
    name: "learn",
    description: "主动学习：从当前对话提炼并蒸馏可复用的技能",
    source: "builtin:mode",
    mode: "learn",
  },
];

export function parseModeSlashCommand(text: string): {
  readonly mode: Exclude<ComposerMode, "default">;
  readonly task: string;
} | null {
  const match = /^\/(plan|goal|learn)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return {
    mode: match[1]!.toLowerCase() as Exclude<ComposerMode, "default">,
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

/** Auto-fill or clear the default learn prompt when switching into or out of learn mode. */
export function resolveLearnModeDraftTransition(input: {
  readonly previousMode: ComposerMode;
  readonly nextMode: ComposerMode;
  readonly draft: string;
  readonly defaultPrompt: string;
}): { readonly text: string; readonly caret: number } | null {
  const defaultTrimmed = input.defaultPrompt.trim();
  const draftTrimmed = input.draft.trim();
  if (input.nextMode === "learn" && input.previousMode !== "learn") {
    if (!draftTrimmed && defaultTrimmed) {
      return { text: input.defaultPrompt, caret: input.defaultPrompt.length };
    }
    return null;
  }
  if (input.previousMode === "learn" && input.nextMode !== "learn") {
    if (draftTrimmed === defaultTrimmed) {
      return { text: "", caret: 0 };
    }
    return null;
  }
  return null;
}

/** Compute the next composer draft when exiting an active mode chip. */
export function resolveModeChipExitDraft(input: {
  readonly mode: ComposerMode;
  readonly draft: string;
  readonly defaultLearnPrompt: string;
}): { readonly text: string; readonly caret: number } | null {
  const previousMode = visibleComposerMode(input.mode, input.draft);
  const typedMode = parseModeSlashCommand(input.draft);
  const baseDraft = typedMode ? typedMode.task : input.draft;
  const transition = resolveLearnModeDraftTransition({
    previousMode,
    nextMode: "default",
    draft: baseDraft,
    defaultPrompt: input.defaultLearnPrompt,
  });
  if (transition) return transition;
  if (typedMode) return { text: typedMode.task, caret: typedMode.task.length };
  return null;
}

/** Resolve the prompt text submitted when learn mode is sent without extra user input. */
export function resolveLearnModeSubmissionText(input: {
  readonly mode: ComposerMode;
  readonly content: string;
  readonly defaultPrompt: string;
  readonly hasImages?: boolean;
  readonly hasStructuredSelection?: boolean;
}): string {
  if (input.content.trim()) return input.content;
  if (input.mode !== "learn" || input.hasStructuredSelection || input.hasImages) {
    return input.content;
  }
  return input.defaultPrompt.trim();
}

export type SlashSkillSuggestion = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly installed: boolean;
  readonly channel?: "community";
  readonly path?: string;
};

export type InstalledSlashSkill = {
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly path?: string;
  readonly absolutePath?: string;
};

export function bindSlashSkill(
  selected: SlashSkillSuggestion,
  installed: readonly InstalledSlashSkill[],
): SlashSkillSuggestion | undefined {
  const exact = selected.path
    ? installed.find((entry) => (entry.absolutePath ?? entry.path) === selected.path)
    : undefined;
  const named = installed.find((entry) => entry.name === selected.name || entry.name === selected.id);
  const directoryMatch = installed.find((entry) =>
    (entry.absolutePath ?? entry.path)?.replace(/\\/g, "/").split("/").at(-2) === selected.id);
  const entry = exact ?? named ?? directoryMatch;
  const path = entry?.absolutePath ?? entry?.path;
  return entry && path ? { ...selected, name: entry.name, path, installed: true } : undefined;
}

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
    .slice(0, 24);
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

export type SlashSkillCatalogEntry = {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly installed: boolean;
  readonly installable: boolean;
  readonly channel?: "community";
};

export function mergeSlashSkills(input: {
  readonly installedSkills: readonly InstalledSlashSkill[];
  readonly officialEntries?: readonly SlashSkillCatalogEntry[];
  readonly communityEntries?: readonly SlashSkillCatalogEntry[];
}): SlashSkillSuggestion[] {
  const choices = new Map<string, SlashSkillSuggestion>();
  for (const skill of input.installedSkills) {
    const path = skill.absolutePath ?? skill.path;
    choices.set(skill.name, {
      id: skill.name,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      installed: true,
      ...(path ? { path } : {}),
    });
  }
  const catalogs = [
    ...(input.officialEntries ?? []),
    ...(input.communityEntries ?? []),
  ];
  for (const entry of catalogs) {
    if (entry.type !== "skill" || !entry.installable) continue;
    const existing = choices.get(entry.id);
    if (existing?.installed) continue;
    choices.set(entry.id, {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      source: entry.source,
      installed: existing?.installed === true || entry.installed,
      ...(entry.channel ? { channel: entry.channel } : {}),
    });
  }
  return [...choices.values()];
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
  skills: readonly Pick<SlashSkillSuggestion, "id" | "name" | "path">[],
  message: string,
): string {
  const references = skills.map((skill) => `【技能引用】${skill.name} · ${skill.id}`
    + (skill.path ? ` · ${JSON.stringify(skill.path.replace(/\\/g, "/"))}` : ""));
  return [references.join("\n"), message.trim()].filter(Boolean).join("\n\n");
}

export function encodeComposerReferences(
  skills: readonly Pick<SlashSkillSuggestion, "id" | "name" | "path">[],
  plugins: readonly { readonly id: string; readonly name: string }[],
  message: string,
): string {
  const skillPrompt = encodeSkillReferencePrompt(skills, "");
  const pluginLines = plugins.map((plugin) => `【插件引用】${plugin.name || plugin.id} · ${plugin.id}`);
  const header = [skillPrompt, ...pluginLines].filter(Boolean).join("\n");
  return [header, message.trim()].filter(Boolean).join("\n\n");
}

export function parseSkillReferencePrompt(text: string): {
  readonly skills: Array<{ readonly name: string; readonly id: string; readonly path?: string }>;
  readonly body: string;
} | null {
  const normalized = text.trimStart();
  const blankLine = normalized.indexOf("\n\n");
  if (blankLine < 0) return null;
  const header = normalized.slice(0, blankLine).split("\n");
  const skills = header.map((line) => {
    const match = /^【技能引用】(.+?) · ([^\n·]+?)(?: · (".*"))?$/.exec(line);
    if (!match) return null;
    let path: string | undefined;
    if (match[3]) {
      try {
        const value: unknown = JSON.parse(match[3]);
        if (typeof value !== "string") return null;
        path = value;
      } catch { return null; }
    }
    return { name: match[1]!.trim(), id: match[2]!.trim(), ...(path ? { path } : {}) };
  });
  if (!skills.length || skills.some((skill) => skill === null)) return null;
  return {
    skills: skills as Array<{ readonly name: string; readonly id: string; readonly path?: string }>,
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
