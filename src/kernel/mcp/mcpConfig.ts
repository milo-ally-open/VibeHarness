import { lstat, readFile, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pluginComponentPaths } from "../extensions/Manifest/pluginComponents.js";

const serverConfigSchema = z.object({
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  auth: z.object({
    type: z.literal("oauth"),
    scopes: z.array(z.string()).optional(),
    clientId: z.string().optional(),
    clientMetadataUrl: z.string().url().or(z.literal("")).optional(),
  }).optional(),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
  enabled: z.boolean().optional(),
}).refine((config) => Boolean(config.command) !== Boolean(config.url), {
  message: "Configure exactly one MCP transport: command or url.",
}).refine((config) => !config.auth || Boolean(config.url), {
  message: "OAuth authentication requires an HTTP MCP server.",
});

export type McpServerConfig = z.infer<typeof serverConfigSchema>;
export type McpServerMap = Record<string, McpServerConfig>;
export type McpServerUpdate = {
  readonly transport: "stdio" | "http";
  readonly command?: string;
  readonly args?: string[];
  readonly env?: Record<string, string>;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly auth?: McpServerConfig["auth"];
  readonly removeEnv?: string[];
  readonly removeHeaders?: string[];
  readonly clearArgs?: boolean;
  readonly timeoutMs?: number;
  readonly enabled?: boolean;
};

export async function readMcpConfig(roots: {
  readonly homeDirectory: string;
  readonly workspaceRoot: string;
  readonly workspaceRoots?: readonly string[];
  readonly pluginRoots?: readonly string[];
}): Promise<{ readonly servers: McpServerMap; readonly errors: readonly string[] }> {
  const servers: McpServerMap = {};
  const errors: string[] = [];
  const paths: Array<{ readonly path: string; readonly pluginDir?: string; readonly toml?: boolean }> = [];
  const addCompatibleConfigs = async (root: string) => {
    for (const [segments, toml] of [
      [[".mcp.json"], false],
      [[".agents", "mcp.json"], false],
      [[".codex", "config.toml"], true],
    ] as const) {
      const candidate = join(root, ...segments);
      try {
        const info = await lstat(candidate).catch(() => undefined);
        if (!info) continue;
        const canonicalRoot = await realpath(root);
        const canonical = await realpath(candidate);
        const rel = relative(canonicalRoot, canonical);
        if (!info.isFile() || info.isSymbolicLink() || rel === ".."
          || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
          errors.push(`${candidate}: configuration must be a regular file inside its root.`);
          continue;
        }
        paths.push({ path: canonical, toml });
      } catch (error) {
        errors.push(`${candidate}: ${errorMessage(error)}`);
      }
    }
  };
  for (const root of roots.workspaceRoots ?? [roots.workspaceRoot]) {
    await addCompatibleConfigs(root);
    try {
      const path = await mcpConfigPath(root, false);
      if (path) paths.push({ path });
    } catch (error) {
      errors.push(`${join(root, ".vibeharness", "mcp.json")}: ${errorMessage(error)}`);
    }
  }
  for (const pluginRoot of roots.pluginRoots ?? []) {
    try {
      const canonicalRoot = await realpath(pluginRoot);
      const components = await pluginComponentPaths(canonicalRoot);
      for (const path of components.mcp) {
        paths.push({ path, pluginDir: canonicalRoot });
      }
    } catch (error) {
      errors.push(`${join(pluginRoot, "mcp.json")}: ${errorMessage(error)}`);
    }
  }
  for (const root of [roots.homeDirectory]) {
    await addCompatibleConfigs(root);
    try {
      const path = await mcpConfigPath(root, false);
      if (path) paths.push({ path });
    } catch (error) {
      errors.push(`${join(root, ".vibeharness", "mcp.json")}: ${errorMessage(error)}`);
    }
  }

  for (const { path, pluginDir, toml } of paths) {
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
      parsed = toml ? Bun.TOML.parse(source) : JSON.parse(source);
    } catch (error) {
      errors.push(`${path}: invalid ${toml ? "TOML" : "JSON"} (${errorMessage(error)})`);
      continue;
    }
    if (toml && isRecord(parsed)) {
      parsed = { mcpServers: parsed.mcp_servers ?? {} };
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
      servers[name] = pluginDir ? expandPluginDirectory(result.data, pluginDir) : result.data;
    }
  }

  return { servers, errors };
}

function expandPluginDirectory(config: McpServerConfig, pluginDir: string): McpServerConfig {
  const replaceDir = (value: string): string => value
    .replaceAll("${VIBEHARNESS_PLUGIN_DIR}", pluginDir)
    .replaceAll("${PLUGIN_ROOT}", pluginDir)
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginDir);
  return {
    ...config,
    ...(config.command ? { command: replaceDir(config.command) } : {}),
    ...(config.args ? { args: config.args.map(replaceDir) } : {}),
    ...(config.env
      ? {
          env: Object.fromEntries(
            Object.entries(config.env).map(([key, value]) => [key, replaceDir(value)]),
          ),
        }
      : {}),
  };
}

export async function writeWorkspaceMcpConfig(
  workspaceRoot: string,
  servers: McpServerMap,
): Promise<void> {
  await writeMcpConfigFile(workspaceRoot, servers);
}

export async function writeMcpConfigFile(
  root: string,
  servers: McpServerMap,
): Promise<void> {
  const validated = z.record(z.string(), serverConfigSchema).parse(servers);
  const path = await mcpConfigPath(root, true);
  if (!path) throw new Error("MCP config path could not be created.");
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

export async function readWorkspaceMcpConfig(workspaceRoot: string): Promise<McpServerMap> {
  return readMcpConfigFile(workspaceRoot);
}

export async function readMcpConfigFile(root: string): Promise<McpServerMap> {
  const path = await mcpConfigPath(root, false);
  if (!path) return {};
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
    throw new TypeError("MCP config must contain a mcpServers object.");
  }
  return z.record(z.string(), serverConfigSchema).parse(parsed.mcpServers);
}

export async function saveWorkspaceMcpServer(
  workspaceRoot: string,
  name: string,
  update: McpServerUpdate,
): Promise<McpServerMap> {
  return saveMcpServerConfig(workspaceRoot, name, update);
}

export async function saveMcpServerConfig(
  root: string,
  name: string,
  update: McpServerUpdate,
): Promise<McpServerMap> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) {
    throw new TypeError(`Invalid MCP server name '${name}'.`);
  }
  const validatedUpdate = z.object({
    transport: z.enum(["stdio", "http"]),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    url: z.string().url().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    auth: serverConfigSchema.shape.auth,
    removeEnv: z.array(z.string()).optional(),
    removeHeaders: z.array(z.string()).optional(),
    clearArgs: z.boolean().optional(),
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
    enabled: z.boolean().optional(),
  }).parse(update);
  const servers = await readMcpConfigFile(root);
  const current = servers[name];
  const next = validatedUpdate.transport === "stdio"
    ? {
      command: validatedUpdate.command ?? (current?.command ? current.command : undefined),
      args: validatedUpdate.clearArgs ? [] : validatedUpdate.args ?? current?.args,
      env: mergeValues(current?.env, validatedUpdate.env, validatedUpdate.removeEnv),
      timeoutMs: validatedUpdate.timeoutMs ?? current?.timeoutMs,
      enabled: validatedUpdate.enabled ?? current?.enabled,
    }
    : {
      url: validatedUpdate.url ?? current?.url,
      headers: mergeValues(current?.headers, validatedUpdate.headers, validatedUpdate.removeHeaders),
      auth: validatedUpdate.auth ?? current?.auth,
      timeoutMs: validatedUpdate.timeoutMs ?? current?.timeoutMs,
      enabled: validatedUpdate.enabled ?? current?.enabled,
    };
  servers[name] = serverConfigSchema.parse(next);
  await writeMcpConfigFile(root, servers);
  return servers;
}

function mergeValues(
  current: Record<string, string> | undefined,
  updated: Record<string, string> | undefined,
  removed: readonly string[] | undefined,
): Record<string, string> {
  const result = { ...current, ...updated };
  for (const name of removed ?? []) delete result[name];
  return result;
}

export async function removeWorkspaceMcpServer(
  workspaceRoot: string,
  name: string,
): Promise<{ readonly servers: McpServerMap; readonly removed: boolean }> {
  return removeMcpServerConfig(workspaceRoot, name);
}

export async function removeMcpServerConfig(
  root: string,
  name: string,
): Promise<{ readonly servers: McpServerMap; readonly removed: boolean }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) {
    throw new TypeError(`Invalid MCP server name '${name}'.`);
  }
  const servers = await readMcpConfigFile(root);
  if (!(name in servers)) return { servers, removed: false };
  delete servers[name];
  await writeMcpConfigFile(root, servers);
  return { servers, removed: true };
}

async function mcpConfigPath(
  rootDirectory: string,
  createDirectory: boolean,
): Promise<string | undefined> {
  if (createDirectory) await mkdir(rootDirectory, { recursive: true });
  else {
    const rootInfo = await lstat(rootDirectory).catch((error: unknown) => {
      if (isMissingFile(error)) return undefined;
      throw error;
    });
    if (!rootInfo) return undefined;
  }
  const root = await realpath(rootDirectory);
  const directory = join(root, ".vibeharness");
  let directoryInfo = await lstat(directory).catch((error: unknown) => {
    if (isMissingFile(error)) return undefined;
    throw error;
  });
  if (!directoryInfo && createDirectory) {
    await mkdir(directory);
    directoryInfo = await lstat(directory);
  }
  if (!directoryInfo) return undefined;
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error("MCP config directory must be a real directory.");
  }
  const canonicalDirectory = await realpath(directory);
  const directoryRelativePath = relative(root, canonicalDirectory);
  if (isAbsolute(directoryRelativePath)
    || directoryRelativePath === ".."
    || directoryRelativePath.startsWith(`..${sep}`)) {
    throw new Error("MCP config directory escapes its root.");
  }
  const path = join(canonicalDirectory, "mcp.json");
  const fileInfo = await lstat(path).catch((error: unknown) => {
    if (isMissingFile(error)) return undefined;
    throw error;
  });
  if (fileInfo?.isSymbolicLink() || (fileInfo && !fileInfo.isFile())) {
    throw new Error("MCP config must be a regular file, not a symlink.");
  }
  return path;
}

export function expandMcpEnvironment(
  value: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) =>
    environment[name] ?? process.env[name] ?? "",
  );
}

export function mcpEnvironmentNames(config: McpServerConfig): string[] {
  const names = new Set<string>();
  const scan = (value: string): void => {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      names.add(match[1]!);
    }
  };
  if (config.command) scan(config.command);
  if (config.url) scan(config.url);
  for (const value of config.args ?? []) scan(value);
  for (const value of Object.values(config.env ?? {})) scan(value);
  for (const value of Object.values(config.headers ?? {})) scan(value);
  return [...names];
}

export function missingMcpEnvironment(
  config: McpServerConfig,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  return mcpEnvironmentNames(config).filter((name) => {
    const value = environment[name] ?? process.env[name];
    return value === undefined || value.length === 0;
  });
}

export function isSafeMcpCredentialName(name: string): boolean {
  const reserved = new Set([
    "PATH", "PATHEXT", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "COMSPEC",
    "TMP", "TEMP", "APPDATA", "LOCALAPPDATA", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE",
    "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV",
  ]);
  return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)
    && !reserved.has(name.toUpperCase())
    && !name.toUpperCase().startsWith("VIBEHARNESS_");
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
