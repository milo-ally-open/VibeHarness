export type SlashCommandSuggestion = {
  readonly name: string;
  readonly description?: string;
  readonly source: string;
};

export function findSlashCommandQuery(text: string): string | null {
  if (!text.startsWith("/") || /\s/.test(text)) return null;
  return text.slice(1).toLowerCase();
}

export function filterSlashCommands(
  commands: readonly SlashCommandSuggestion[],
  query: string,
): SlashCommandSuggestion[] {
  return commands
    .filter((command) => command.name.toLowerCase().startsWith(query))
    .slice(0, 8);
}

export function insertSlashCommand(name: string): string {
  return `/${name} `;
}
