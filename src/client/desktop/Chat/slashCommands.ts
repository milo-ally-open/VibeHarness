export type SlashCommandSuggestion = {
  readonly name: string;
  readonly description?: string;
  readonly source: string;
  readonly pluginName?: string;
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
