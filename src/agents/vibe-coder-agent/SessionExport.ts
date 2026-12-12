import type { Session } from "@vibeharness/sdk";

function headingText(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[\[\]`*_#]/g, "\\$&")
    .trim();
}

export function exportSessionMarkdown(session: Session, title?: string): string {
  const fallbackTitle = session.messages.find((message) => message.role === "user")?.content;
  const heading = headingText(title?.trim() || fallbackTitle?.slice(0, 100) || "对话记录");
  const sections = session.messages.map((message) => {
    const role = message.role === "user"
      ? "用户"
      : message.role === "assistant"
        ? "VibeHarness"
        : `工具：${headingText(message.name ?? "result")}`;
    return `## ${role}\n\n${message.content.trimEnd()}`;
  });

  return [
    `# ${heading}`,
    "",
    `- Session: \`${session.id}\``,
    `- Created: ${session.createdAt.toISOString()}`,
    `- Updated: ${session.updatedAt.toISOString()}`,
    "",
    ...sections.flatMap((section) => ["---", "", section, ""]),
  ].join("\n");
}
