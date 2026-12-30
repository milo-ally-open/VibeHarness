import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

const pluginExtensions = new Set([".ts", ".mts", ".js", ".mjs", ".cjs"]);
const entryNames = ["index.ts", "index.mts", "index.js", "index.mjs", "index.cjs"];
const pluginIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export type ManualPluginRecord = {
  readonly id: string;
  readonly name: string;
  readonly addedAt: string;
};

export class ManualPluginStoreError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export async function importManualPlugin(input: {
  readonly sourcePath: string;
  readonly extensionRoot: string;
  readonly markerRoot: string;
  readonly reservedIds?: readonly string[];
}): Promise<ManualPluginRecord> {
  const source = resolve(input.sourcePath);
  const sourceInfo = await lstat(source).catch(() => undefined);
  if (!sourceInfo || sourceInfo.isSymbolicLink()) {
    throw new ManualPluginStoreError("Choose an existing file or a real plugin directory.");
  }

  const isDirectory = sourceInfo.isDirectory();
  if (!isDirectory && !sourceInfo.isFile()) {
    throw new ManualPluginStoreError("The selected plugin source must be a file or directory.");
  }
  if (!isDirectory && !pluginExtensions.has(extname(source).toLowerCase())) {
    throw new ManualPluginStoreError("Plugin files must use .ts, .mts, .js, .mjs, or .cjs.");
  }

  const id = normalizePluginId(basename(source, isDirectory ? undefined : extname(source)));
  if (input.reservedIds?.includes(id)) {
    throw new ManualPluginStoreError(`An extension named '${id}' is already present in this runtime.`, 409);
  }
  const extensionRoot = resolve(input.extensionRoot);
  const target = join(extensionRoot, id);
  if (await exists(target)) {
    throw new ManualPluginStoreError(`An extension named '${id}' is already installed.`, 409);
  }
  if (await exists(join(resolve(input.markerRoot), `manual-plugin-${id}.json`))) {
    throw new ManualPluginStoreError(`An extension named '${id}' already has a marketplace marker.`, 409);
  }
  const canonicalSource = await realpath(source);
  if (isDirectory) await assertCopyableTree(canonicalSource);

  await mkdir(dirname(extensionRoot), { recursive: true });
  const stagingRoot = await mkdtemp(join(dirname(extensionRoot), ".vibeharness-extension-import-"));
  const stagedExtension = join(stagingRoot, id);
  const addedAt = new Date().toISOString();
  let installedByThisCall = false;
  try {
    await mkdir(stagedExtension, { recursive: true });
    if (isDirectory) {
      await copyExtensionTree(canonicalSource, stagedExtension);
    } else {
      const stagedEntry = `index${extname(source).toLowerCase()}`;
      await copyFileWithoutSymlink(canonicalSource, join(stagedExtension, stagedEntry));
      await writeManifest(stagedExtension, {
        id,
        name: basename(source, extname(source)),
        version: "1.0.0",
        apiVersion: 1,
        permissions: ["tools"],
        main: stagedEntry,
      });
    }

    await normalizeDirectoryManifest(stagedExtension, id);
    await validatePackage(stagedExtension, id);

    await mkdir(extensionRoot, { recursive: true });
    if (await exists(target)) {
      throw new ManualPluginStoreError(`An extension named '${id}' is already installed.`, 409);
    }
    await rename(stagedExtension, target);
    installedByThisCall = true;
    const record = { id, name: await readExtensionName(target), addedAt };
    await writeMarker(input.markerRoot, record);
    return record;
  } catch (error) {
    if (installedByThisCall) {
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

export async function listManualPlugins(markerRoot: string): Promise<readonly ManualPluginRecord[]> {
  const names = await readdir(markerRoot).catch(() => []);
  const records: ManualPluginRecord[] = [];
  for (const filename of names) {
    const match = /^manual-plugin-([a-z0-9][a-z0-9._-]{0,63})\.json$/.exec(filename);
    if (!match) continue;
    const parsed: unknown = await readFile(join(markerRoot, filename), "utf8")
      .then((content) => JSON.parse(content) as unknown)
      .catch(() => undefined);
    if (!isRecord(parsed) || parsed.id !== match[1]
      || typeof parsed.name !== "string" || typeof parsed.addedAt !== "string") continue;
    records.push({ id: match[1]!, name: parsed.name, addedAt: parsed.addedAt });
  }
  return records.sort((left, right) => right.addedAt.localeCompare(left.addedAt));
}

export async function uninstallManualPlugin(input: {
  readonly id: string;
  readonly extensionRoot: string;
  readonly markerRoot: string;
}): Promise<void> {
  const id = normalizePluginId(input.id);
  const markerPath = join(resolve(input.markerRoot), `manual-plugin-${id}.json`);
  const marker = await readFile(markerPath, "utf8")
    .then((content) => JSON.parse(content) as unknown)
    .catch(() => undefined);
  if (!isRecord(marker) || marker.id !== id) {
    throw new ManualPluginStoreError(`Extension '${id}' is not managed by the marketplace.`, 404);
  }

  const root = await realpath(input.extensionRoot).catch(() => undefined);
  if (!root) throw new ManualPluginStoreError(`Extension '${id}' is missing.`, 404);
  const target = resolve(root, id);
  if (dirname(target) !== root) {
    throw new ManualPluginStoreError("The managed extension path is invalid.", 400);
  }
  const targetInfo = await lstat(target).catch(() => undefined);
  if (!targetInfo?.isDirectory() || targetInfo.isSymbolicLink()) {
    throw new ManualPluginStoreError(`Extension '${id}' is missing.`, 404);
  }
  await rm(target, { recursive: true, force: true });
  await rm(markerPath, { force: true });
}

function normalizePluginId(value: string): string {
  const id = value.toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!pluginIdPattern.test(id) || id.includes("..")) {
    throw new ManualPluginStoreError("Plugin name must produce a safe lowercase id.");
  }
  return id;
}

async function normalizeDirectoryManifest(directory: string, id: string): Promise<void> {
  const manifestPath = join(directory, "plugin.json");
  if (await exists(manifestPath)) {
    const parsed: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
    if (!isRecord(parsed)) throw new ManualPluginStoreError("plugin.json must contain an object.");
    if (parsed.apiVersion !== undefined && parsed.apiVersion !== 1) {
      throw new ManualPluginStoreError("This extension uses an unsupported plugin API version.");
    }
    const permissions = normalizePermissions(parsed.permissions);
    const normalized: Record<string, unknown> = {
      ...parsed,
      id,
      apiVersion: 1,
      permissions,
    };
    if (typeof parsed.main === "string") {
      normalized.main = parsed.main;
    } else {
      const main = await findEntry(directory);
      if (main) normalized.main = main;
      else delete normalized.main;
    }
    await writeManifest(directory, normalized);
    return;
  }

  const packageJson = join(directory, "package.json");
  const metadata = await readFile(packageJson, "utf8")
    .then((content) => JSON.parse(content) as unknown)
    .catch(() => undefined);
  const main = isRecord(metadata) && typeof metadata.main === "string"
    ? metadata.main
    : await findEntry(directory);
  if (!main) throw new ManualPluginStoreError("Plugin directory needs plugin.json or an index.* entry.");
  await writeManifest(directory, {
    id,
    name: isRecord(metadata) && typeof metadata.name === "string" ? metadata.name : id,
    version: isRecord(metadata) && typeof metadata.version === "string" ? metadata.version : "1.0.0",
    apiVersion: 1,
    permissions: ["tools"],
    main,
  });
}

async function findEntry(directory: string): Promise<string> {
  for (const name of entryNames) {
    if (await exists(join(directory, name))) return name;
  }
  return "";
}

async function validatePackage(directory: string, id: string): Promise<void> {
  const manifest = JSON.parse(await readFile(join(directory, "plugin.json"), "utf8")) as Record<string, unknown>;
  if (manifest.id !== id || manifest.apiVersion !== 1 || !Array.isArray(manifest.permissions)
    || manifest.permissions.length === 0
    || manifest.permissions.some((permission) => permission !== "tools"
      && permission !== "tool-hooks" && permission !== "commands"
      && permission !== "storage" && permission !== "lifecycle-hooks"
      && permission !== "browser" && permission !== "computer-use")) {
    throw new ManualPluginStoreError("Plugin manifest is incompatible with VibeHarness extensions.");
  }
  if (manifest.main === undefined) {
    const mcpInfo = await lstat(join(directory, "mcp.json")).catch(() => undefined);
    if (mcpInfo?.isFile() && !mcpInfo.isSymbolicLink()) return;
  }
  if (typeof manifest.main !== "string" || !pluginExtensions.has(extname(manifest.main).toLowerCase())) {
    throw new ManualPluginStoreError("Plugin manifest must point to a supported source entry.");
  }
  const entry = resolve(directory, manifest.main);
  const entryRelativePath = relative(directory, entry);
  if (isAbsolute(entryRelativePath) || entryRelativePath === ".."
    || entryRelativePath.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new ManualPluginStoreError("Plugin main must stay inside the plugin directory.");
  }
  const entryInfo = await lstat(entry).catch(() => undefined);
  if (!entryInfo?.isFile() || entryInfo.isSymbolicLink()) {
    throw new ManualPluginStoreError("Plugin entry must be a regular file.");
  }
}

function normalizePermissions(
  value: unknown,
): readonly ("tools" | "tool-hooks" | "commands" | "storage" | "lifecycle-hooks" | "browser" | "computer-use")[] {
  if (value === undefined) return ["tools"];
  if (!Array.isArray(value) || value.length === 0
    || value.some((permission) => permission !== "tools"
      && permission !== "tool-hooks" && permission !== "commands"
      && permission !== "storage" && permission !== "lifecycle-hooks"
      && permission !== "browser" && permission !== "computer-use")) {
    throw new ManualPluginStoreError(
      "Extensions may request only the 'tools', 'tool-hooks', 'commands', 'storage', 'lifecycle-hooks', 'browser', and 'computer-use' permissions.",
    );
  }
  return [...new Set(value)] as ("tools" | "tool-hooks" | "commands" | "storage" | "lifecycle-hooks" | "browser" | "computer-use")[];
}

async function copyExtensionTree(source: string, destination: string): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    if (entry.isSymbolicLink()) {
      throw new ManualPluginStoreError(`Plugin contains a symbolic link: ${entry.name}`);
    }
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true });
      await copyExtensionTree(from, to);
    } else if (entry.isFile()) {
      await copyFileWithoutSymlink(from, to);
    }
  }
}

async function assertCopyableTree(root: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    if (entry.isSymbolicLink()) {
      throw new ManualPluginStoreError(`Plugin contains a symbolic link: ${entry.name}`);
    }
    if (entry.isDirectory()) await assertCopyableTree(join(root, entry.name));
  }
}

async function copyFileWithoutSymlink(source: string, destination: string): Promise<void> {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new ManualPluginStoreError(`Plugin source must be a regular file: ${basename(source)}`);
  }
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, await readFile(source), { flag: "wx" });
}

async function writeManifest(directory: string, manifest: Record<string, unknown>): Promise<void> {
  await writeFile(join(directory, "plugin.json"), JSON.stringify(manifest, null, 2), { flag: "w" });
}

async function writeMarker(markerRoot: string, record: ManualPluginRecord): Promise<void> {
  const directory = resolve(markerRoot);
  await mkdir(directory, { recursive: true });
  const markerPath = join(directory, `manual-plugin-${record.id}.json`);
  const temporaryPath = `${markerPath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(record, null, 2), { flag: "wx" });
  await rename(temporaryPath, markerPath);
}

async function readExtensionName(directory: string): Promise<string> {
  const manifest = JSON.parse(await readFile(join(directory, "plugin.json"), "utf8")) as Record<string, unknown>;
  return typeof manifest.name === "string" ? manifest.name : String(manifest.id);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
