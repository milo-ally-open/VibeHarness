export type SlashCommandSuggestion = {
  readonly name: string;
  readonly description?: string;
  readonly source: string;
  readonly pluginName?: string;
};

export type SlashSkillSuggestion = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly installed: boolean;
  readonly channel?: "community";
};

export function findSlashCommandQuery(text: string): string | null {
  if (!text.startsWith("/") || /\s/.test(text)) return null;
  return text.slice(1).toLowerCase();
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
      const leftGroup = isPluginCommand(left) ? 1 : 0;
      const rightGroup = isPluginCommand(right) ? 1 : 0;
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
