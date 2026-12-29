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

/** Parse the structured reference header used by the main chat composer. */
export function parseUserMessage(content: string): ParsedUserMessage {
  const lines = content.split("\n");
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
    return { command: null, attachments: [], chips: [], body: content };
  }
  if (lines[index] === "") index += 1;
  return { command, attachments, chips, body: lines.slice(index).join("\n") };
}

/** Return the user-authored text without the protocol header shown as chips. */
export function userMessagePlainText(content: string): string {
  const parsed = parseUserMessage(content);
  return parsed.body.trim() ? parsed.body : content;
}

/** Replace only the authored body while retaining attachment/skill/command headers. */
export function replaceUserMessageBody(content: string, body: string): string {
  const parsed = parseUserMessage(content);
  const header = parsed.body === content ? "" : content.slice(0, content.length - parsed.body.length);
  return `${header}${body.trim()}`;
}
