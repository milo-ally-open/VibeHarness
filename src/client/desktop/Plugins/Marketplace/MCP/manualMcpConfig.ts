import { translate } from "../../../I18n/i18n.js";

export type ManualMcpServer = {
  readonly name: string;
  readonly server: Record<string, unknown>;
};

export function parseManualMcpJson(text: string, fallbackId: string): ManualMcpServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(translate("manualMcp.invalidJson"));
  }
  if (!isRecord(parsed)) throw new Error(translate("manualMcp.jsonMustBeObject"));

  const configuredServers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
  const entries = configuredServers
    ? Object.entries(configuredServers)
    : [[fallbackId, parsed] as const];
  if (entries.length === 0) throw new Error(translate("manualMcp.atLeastOneServer"));

  return entries.map(([name, value]) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) {
      throw new Error(translate("manualMcp.invalidServerName", { name: name || translate("manualMcp.emptyName") }));
    }
    if (!isRecord(value)) throw new Error(translate("manualMcp.serverMustBeObject", { name }));
    const hasCommand = typeof value.command === "string" && value.command.trim().length > 0;
    const hasUrl = typeof value.url === "string" && value.url.trim().length > 0;
    if (hasCommand === hasUrl) {
      throw new Error(translate("manualMcp.commandOrUrlExclusive", { name }));
    }
    return {
      name,
      server: {
        ...value,
        transport: hasUrl ? "http" : "stdio",
      },
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
