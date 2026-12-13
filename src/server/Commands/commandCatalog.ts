import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ExtensionCommandInfo } from "@vibeharness/agent";

export type AgentCommandInfo = {
  readonly name: string;
  readonly description?: string;
  readonly source: "workspace" | "user" | `plugin:${string}`;
  readonly pluginName?: string;
};

export type ExtensionCommandSource = {
  listCommands(): readonly ExtensionCommandInfo[];
  listExtensions?(): readonly { readonly id: string; readonly name: string }[];
  resolveCommand(text: string): Promise<string | null>;
};

export type MarkdownCommandRoot = {
  readonly directory: string;
  readonly boundary: string;
  readonly source: "workspace" | "user";
};

type MarkdownCommand = AgentCommandInfo & {
  readonly source: "workspace" | "user";
  readonly body: string;
};

export type CommandCatalog = {
  list(): Promise<AgentCommandInfo[]>;
  resolve(text: string): Promise<string | null>;
};

export function createCommandCatalog(options: {
  readonly roots: readonly MarkdownCommandRoot[];
  readonly extensions: ExtensionCommandSource;
}): CommandCatalog {
  return {
    async list() {
      const markdown = await discoverMarkdownCommands(options.roots);
      const names = new Set(markdown.map((command) => command.name));
      const pluginCommands = options.extensions.listCommands()
        .filter((command) => !names.has(command.name))
        .map((command) => {
          const pluginName = options.extensions.listExtensions?.()
            .find((extension) => `plugin:${extension.id}` === command.source)?.name;
          return {
            ...command,
            ...(pluginName ? { pluginName } : {}),
          };
        });
      const markdownInfo = markdown.map(({ name, description, source }) => ({
        name,
        ...(description === undefined ? {} : { description }),
        source,
      }));
      return [...markdownInfo, ...pluginCommands]
        .sort((left, right) => left.name.localeCompare(right.name));
    },
    async resolve(text) {
      const marked = splitPluginCommandPrompt(text);
      const parsed = parseCommandLine(marked?.commandText ?? text);
      if (!parsed) return null;

      if (marked) {
        const expanded = await options.extensions.resolveCommand(marked.commandText);
        return expanded === null ? null : `${marked.header}\n\n${expanded}`;
      }

      const markdown = await discoverMarkdownCommands(options.roots);
      const command = markdown.find((item) => item.name === parsed.name);
      if (command) return expandCommandTemplate(command.body, parsed.argumentsText);
      return options.extensions.resolveCommand(text);
    },
  };
}

function splitPluginCommandPrompt(text: string): {
  readonly header: string;
  readonly commandText: string;
} | null {
  const match = /^(【插件命令】[^\n]+)\n+([\s\S]+)$/.exec(text.trim());
  if (!match || !match[2]!.trimStart().startsWith("/")) return null;
  return { header: match[1]!, commandText: match[2]!.trim() };
}

export async function discoverMarkdownCommands(
  roots: readonly MarkdownCommandRoot[],
): Promise<MarkdownCommand[]> {
  const byName = new Map<string, MarkdownCommand>();
  for (const root of roots) {
    const canonicalRoot = await realpath(root.directory).catch(() => undefined);
    const canonicalBoundary = await realpath(root.boundary).catch(() => undefined);
    if (!canonicalRoot || !canonicalBoundary || !isWithin(canonicalBoundary, canonicalRoot)) continue;

    const entries = await readdir(canonicalRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
      const name = entry.name.slice(0, -3);
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name) || byName.has(name)) continue;

      const filePath = join(canonicalRoot, entry.name);
      try {
        const info = await lstat(filePath);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        const canonicalFile = await realpath(filePath);
        if (!isWithin(canonicalRoot, canonicalFile)) continue;
        const parsed = parseMarkdownCommand(await readFile(canonicalFile, "utf8"));
        if (!parsed.body) continue;
        byName.set(name, {
          name,
          ...(parsed.description ? { description: parsed.description } : {}),
          source: root.source,
          body: parsed.body,
        });
      } catch {
        // Invalid or concurrently removed command files are not exposed.
      }
    }
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function expandCommandTemplate(body: string, argumentsText: string): string {
  const args = argumentsText.trim();
  if (body.includes("$ARGUMENTS")) return body.replaceAll("$ARGUMENTS", args);
  return args ? `${body}\n\nArguments: ${args}` : body;
}

function parseCommandLine(text: string): { name: string; argumentsText: string } | null {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trimStart());
  if (!match) return null;
  return { name: match[1]!, argumentsText: match[2] ?? "" };
}

function parseMarkdownCommand(raw: string): { description?: string; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { body: normalized.trim() };
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return { body: normalized.trim() };

  let description: string | undefined;
  for (const line of normalized.slice(4, end).split("\n")) {
    const pair = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (pair?.[1]?.toLowerCase() !== "description") continue;
    description = pair[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  const body = normalized.slice(end + 4).replace(/^\n+/, "").trim();
  return { ...(description ? { description } : {}), body };
}

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === ""
    || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}
