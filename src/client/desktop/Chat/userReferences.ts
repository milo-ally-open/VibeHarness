export type UserAttachmentReference = {
  readonly name: string;
  readonly path: string;
  readonly isDirectory?: boolean;
};

export type UserReferenceChip =
  | { readonly kind: "skill" | "plugin"; readonly id: string; readonly name: string };

export type UserCommandReference = {
  readonly name: string;
  readonly pluginId: string;
  readonly command: string;
};

export type ParsedUserMessage = {
  readonly command: UserCommandReference | null;
  readonly attachments: readonly UserAttachmentReference[];
  readonly chips: readonly UserReferenceChip[];
  readonly body: string;
};

const ATTACHMENT_LINE = /^【附件】(.*?) · (.+)$/;
const SKILL_LINE = /^【技能引用】(.+?) · ([^\n·]+?)(?: · ".*")?$/;
const PLUGIN_LINE = /^【插件引用】(.+?) · ([^\n·]+)$/;
const COMMAND_LINE = /^【插件命令】(.*?)(?:\n|$)/;

function parseCommand(content: string): UserCommandReference | null {
  const match = COMMAND_LINE.exec(content);
  if (!match) return null;
  const parts = match[1]!.split(" · ");
  if (parts.length < 3) return null;
  const [name, pluginId, command] = parts;
  if (!name?.trim() || !pluginId?.trim() || !command?.trim()) return null;
  return { name: name.trim(), pluginId: pluginId.trim(), command: command.trim() };
}

function parseAttachment(line: string): UserAttachmentReference | null {
  const match = ATTACHMENT_LINE.exec(line);
  if (!match) return null;
  const rawName = match[1]!.trim();
  const path = match[2]!.trim();
  if (!path) return null;
  const isDirectory = rawName.endsWith("/");
  const name = isDirectory ? rawName.replace(/\/+$/, "") : rawName;
  return {
    name: name || path,
    path,
    ...(isDirectory ? { isDirectory: true } : {}),
  };
}

function extractTrailingQuotedAttachments(content: string): {
  readonly body: string;
  readonly suffix: string;
  readonly attachments: readonly UserAttachmentReference[];
} {
  const separator = content.lastIndexOf("\n\n");
  const candidate = content.slice(separator < 0 ? 0 : separator + 2);
  const matches = [...candidate.matchAll(/@"((?:\\.|[^"\\\r\n])+)"/g)];
  if (matches.length === 0) return { body: content, suffix: "", attachments: [] };

  let cursor = 0;
  const attachments: UserAttachmentReference[] = [];
  for (const match of matches) {
    const start = match.index ?? -1;
    const path = decodeQuotedMentionPath(match[1] ?? "").trim();
    if (start < cursor || candidate.slice(cursor, start).trim() || !path) {
      return { body: content, suffix: "", attachments: [] };
    }
    const isDirectory = /[\\/]$/u.test(path);
    const normalizedPath = path.replace(/[\\/]+$/u, "");
    // Workspace paths use forward slashes on every platform. A backslash can
    // be a literal filename character on POSIX, so treat it as a separator
    // only for an explicitly Windows-style absolute path.
    const windowsAbsolute = /^[A-Za-z]:[\\/]/u.test(normalizedPath) || normalizedPath.startsWith("\\\\");
    const name = normalizedPath.split(windowsAbsolute ? /[\\/]/u : "/").at(-1) || path;
    attachments.push({ name, path, ...(isDirectory ? { isDirectory: true } : {}) });
    cursor = start + match[0].length;
  }
  if (candidate.slice(cursor).trim()) return { body: content, suffix: "", attachments: [] };

  const suffixStart = separator < 0 ? 0 : separator;
  return {
    body: content.slice(0, suffixStart),
    suffix: content.slice(suffixStart),
    attachments,
  };
}

function decodeQuotedMentionPath(path: string): string {
  return path.replace(/\\(["\\])/gu, "$1");
}

/** Parse the structured reference header used by the main chat composer. */
export function parseUserMessage(content: string): ParsedUserMessage {
  const trailingReferences = extractTrailingQuotedAttachments(content);
  const lines = trailingReferences.body.split("\n");
  const attachments: UserAttachmentReference[] = [];
  const chips: UserReferenceChip[] = [];
  const command = parseCommand(lines[0] ?? "");
  let index = command ? 1 : 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const attachment = parseAttachment(line);
    if (attachment) {
      attachments.push(attachment);
      index += 1;
      continue;
    }
    if (command) break;

    const skill = SKILL_LINE.exec(line);
    if (skill) {
      chips.push({ kind: "skill", id: skill[2]!.trim(), name: skill[1]!.trim() });
      index += 1;
      continue;
    }
    const plugin = PLUGIN_LINE.exec(line);
    if (plugin) {
      chips.push({ kind: "plugin", id: plugin[2]!.trim(), name: plugin[1]!.trim() });
      index += 1;
      continue;
    }
    break;
  }

  if (!command && attachments.length === 0 && chips.length === 0) {
    if (trailingReferences.attachments.length > 0) {
      return { command, attachments: trailingReferences.attachments, chips, body: lines.join("\n") };
    }
    return { command: null, attachments: [], chips: [], body: content };
  }
  if (lines[index] === "") index += 1;
  attachments.push(...trailingReferences.attachments);
  return { command, attachments, chips, body: lines.slice(index).join("\n") };
}

/** Return the user-authored text without the protocol header shown as chips. */
export function userMessagePlainText(content: string): string {
  const parsed = parseUserMessage(content);
  return parsed.body.trim() ? parsed.body : content;
}

/** Replace only the authored body while retaining attachment/skill/command headers. */
export function replaceUserMessageBody(content: string, body: string): string {
  const trailingReferences = extractTrailingQuotedAttachments(content);
  const parsed = parseUserMessage(trailingReferences.body);
  const header = parsed.body === trailingReferences.body
    ? ""
    : trailingReferences.body.slice(0, trailingReferences.body.length - parsed.body.length);
  return `${header}${body.trim()}${trailingReferences.suffix}`;
}
