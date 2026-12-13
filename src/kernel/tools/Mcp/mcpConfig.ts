import { readFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

const serverConfigSchema = z.object({
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
  enabled: z.boolean().optional(),
}).refine((config) => Boolean(config.command) !== Boolean(config.url), {
  message: "Configure exactly one MCP transport: command or url.",
});

export type McpServerConfig = z.infer<typeof serverConfigSchema>;
export type McpServerMap = Record<string, McpServerConfig>;

export async function readMcpConfig(roots: {
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
}): Promise<{ readonly servers: McpServerMap; readonly errors: readonly string[] }> {
  const servers: McpServerMap = {};
  const errors: string[] = [];
  const paths = [
    join(roots.homeDirectory, ".vibeharness", "mcp.json"),
    join(roots.workspaceRoot, ".vibeharness", "mcp.json"),
  ];

  for (const path of paths) {
    let source: string;
    try {
      source = await readFile(path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) continue;
      errors.push(`${path}: ${errorMessage(error)}`);
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      errors.push(`${path}: invalid JSON (${errorMessage(error)})`);
      continue;
    }
    if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
      errors.push(`${path}: expected an object with a mcpServers map.`);
      continue;
    }

    for (const [name, candidate] of Object.entries(parsed.mcpServers)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) {
        errors.push(`${path}: invalid MCP server name '${name}'.`);
        continue;
      }
      const result = serverConfigSchema.safeParse(candidate);
      if (!result.success) {
        errors.push(`${path}: invalid MCP server '${name}': ${result.error.issues[0]?.message}`);
        continue;
      }
      servers[name] = result.data;
    }
  }

  return { servers, errors };
}

export async function writeWorkspaceMcpConfig(
  workspaceRoot: string,
  servers: McpServerMap,
): Promise<void> {
  const validated = z.record(z.string(), serverConfigSchema).parse(servers);
  const path = join(workspaceRoot, ".vibeharness", "mcp.json");
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify({ mcpServers: validated }, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export function expandMcpEnvironment(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) =>
    process.env[name] ?? "",
  );
}

export function missingMcpEnvironment(config: McpServerConfig): string[] {
  const missing = new Set<string>();
  const scan = (value: string): void => {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      const current = process.env[match[1]!];
      if (current === undefined || current.length === 0) missing.add(match[1]!);
    }
  };
  if (config.command) scan(config.command);
  if (config.url) scan(config.url);
  for (const value of config.args ?? []) scan(value);
  for (const value of Object.values(config.env ?? {})) scan(value);
  for (const value of Object.values(config.headers ?? {})) scan(value);
  return [...missing];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
