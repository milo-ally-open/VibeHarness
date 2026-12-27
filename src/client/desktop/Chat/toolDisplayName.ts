import { translate } from "../I18n/i18n.js";

function readablePart(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ").trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** Hide only the generated MCP suffix, leaving unrelated names intact. */
export function readableMcpName(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)_([a-f0-9]{10})$/i.exec(tool);
  if (mcp) return [readablePart(mcp[1]!), readablePart(mcp[2]!)].filter(Boolean).join(" · ");
  return tool;
}

/** Format names for people without changing execution identifiers. */
export function toolDisplayName(tool: string): string {
  const translated = translate(`tool.name.${tool}`);
  return translated !== `tool.name.${tool}` ? translated : readableMcpName(tool);
}
