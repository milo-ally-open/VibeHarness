export type ManualMcpServer = {
  readonly name: string;
  readonly server: Record<string, unknown>;
};

export function parseManualMcpJson(text: string, fallbackId: string): ManualMcpServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error("JSON 配置格式无效。");
  }
  if (!isRecord(parsed)) throw new Error("JSON 配置必须是对象。");

  const configuredServers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
  const entries = configuredServers
    ? Object.entries(configuredServers)
    : [[fallbackId, parsed] as const];
  if (entries.length === 0) throw new Error("mcpServers 中至少需要配置一个服务器。");

  return entries.map(([name, value]) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) {
      throw new Error(`MCP 服务器名称无效：${name || "(空)"}`);
    }
    if (!isRecord(value)) throw new Error(`MCP 服务器“${name}”配置必须是对象。`);
    const hasCommand = typeof value.command === "string" && value.command.trim().length > 0;
    const hasUrl = typeof value.url === "string" && value.url.trim().length > 0;
    if (hasCommand === hasUrl) {
      throw new Error(`MCP 服务器“${name}”必须且只能配置 command 或 url。`);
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
