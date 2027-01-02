const { app, BrowserWindow, Notification, dialog, ipcMain, nativeTheme, protocol, safeStorage, screen, shell } = require("electron");
const { spawn } = require("node:child_process");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { homedir } = require("node:os");
const { existsSync } = require("node:fs");
const { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

for (const arg of process.argv.slice(1)) {
  if (arg.startsWith("--vh-project-root=")) {
    process.env.VIBEHARNESS_PROJECT_ROOT = arg.slice("--vh-project-root=".length);
  } else if (arg.startsWith("--vh-bun-executable=")) {
    process.env.VIBEHARNESS_BUN_EXECUTABLE = arg.slice("--vh-bun-executable=".length);
  } else if (arg.startsWith("--vh-dev=")) {
    process.env.VIBEHARNESS_DEV_MODE = arg.slice("--vh-dev=".length);
  } else if (arg.startsWith("--vh-home=")) {
    process.env.VIBEHARNESS_HOME = arg.slice("--vh-home=".length);
  }
}
const { configureDesktopChromiumPaths } = require("./Workspace/vibeharnessHome.cjs");

// Set Chromium paths before loading host controllers or waiting for app readiness.
// Keep the original path for the one-time user data migration.
const { previousUserData: previousDesktopUserData, layout: vibeHarnessHomeLayout } = configureDesktopChromiumPaths(app, {
  env: process.env,
  homeDir: homedir(),
  installRoot: app.isPackaged ? path.dirname(process.execPath) : process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath(),
});
const { createBrowserHostController } = require("./Browser/browserHost.cjs");
const { createComputerHostController } = require("./Computer/computerHost.cjs");
const { createSessionBrowsers } = require("./Browser/sessionBrowsers.cjs");
const { createBrowserSettingsStore } = require("./Browser/browserSettingsStore.cjs");
const {
  createTrustedAgentEnvironment,
  ensureCredentialsKey,
} = require("./Credentials/credentialKey.cjs");
const { isMcpCredentialName } = require("./Credentials/mcpCredentials.cjs");
const {
  readMcpCredentialsForStartup,
  updateMcpCredentials,
} = require("./Credentials/mcpCredentials.cjs");
const { startWithCachedBundleRecovery } = require("./Workspace/agentServerStartup.cjs");
const {
  WALLPAPER_EXTENSIONS,
  importWallpapers,
  readWallpaperSettings,
  removeWallpaper,
  wallpaperResponse,
  writeWallpaperSettings,
} = require("./Background/wallpaper.cjs");
const {
  NOTIFICATION_SOUND_EXTENSIONS,
  importNotificationSound,
  notificationSoundResponse,
  readNotificationSoundSettings,
  resetNotificationSound,
  writeNotificationSoundSettings,
} = require("./Notifications/notificationSoundStore.cjs");
const { createNativeNotificationController } = require("./Notifications/nativeNotification.cjs");
const { createTerminalSessions } = require("./Inspector/terminalSessions.cjs");
const { normalizeHostLocale, translateHost } = require("./I18n/hostI18n.cjs");
const { copyDirectoryWithoutOverwriting, migrateLegacyDataOnce, shouldImportLegacyCache } = require("./Workspace/dataMigration.cjs");
const {
  clampWindowBounds,
  createDesktopStateStore,
  resolveStartupWorkspace,
} = require("./Workspace/desktopStateStore.cjs");
const {
  addFolderToWorkspace,
  createWorkspaceEntry,
  findWorkspace,
  findWorkspaceByFolderPath,
  normalizeWorkspaceRegistry,
  removeFolderFromWorkspace,
  renameWorkspaceEntry,
  workspaceContainsPath,
} = require("./Workspace/workspaceRegistry.cjs");

protocol.registerSchemesAsPrivileged([{
  scheme: "vibe-media",
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
    codeCache: true,
  },
}]);

let rendererServer;
let mainWindow;
let serverUrl;
let workspaceGateway;
let workspaceGatewayUrl;
let rendererUrl;
let workspaceRoot;
let terminalSessions;
let workspaceRegistryPath;
let workspaceNamesPath;
let applicationDataRoot;
let userDataFallbackActive = false;
let registeredWorkspaces = [];
let registeredWorkspaceDefs = [];
let workspaceActivationSequence = 0;
const agentHostToken = randomBytes(32).toString("base64url");
// Keep one Agent server per workspace so switching does not cold-start the whole runtime
// or terminate tool calls that are still running in the previous workspace, while bounding
// total idle background servers so adding workspaces stays lightweight.
const workspaceServers = new Map();
const startingWorkspaceServers = new Map();
const activeGatewaySockets = new Map();
const MAX_WARM_WORKSPACE_SERVERS = 3;
const IDLE_WORKSPACE_SERVER_REAP_MS = 3 * 60_000;
let pendingRendererState = null;
let rendererStateSaveTimer = null;

function currentRendererState() {
  return pendingRendererState ?? desktopStateStore.getState().rendererState;
}

function currentHostLocale() {
  return normalizeHostLocale(currentRendererState()["vibeharness.locale"]);
}

function flushRendererState() {
  if (rendererStateSaveTimer) {
    clearTimeout(rendererStateSaveTimer);
    rendererStateSaveTimer = null;
  }
  if (pendingRendererState !== null) {
    const next = pendingRendererState;
    pendingRendererState = null;
    desktopStateStore.setRendererState(next);
  }
}

function scheduleRendererStateSave(next) {
  pendingRendererState = next;
  if (rendererStateSaveTimer) clearTimeout(rendererStateSaveTimer);
  rendererStateSaveTimer = setTimeout(() => {
    flushRendererState();
  }, 100);
}

const desktopStateStore = createDesktopStateStore({
  getFilePath: () => path.join(app.getPath("userData"), "desktop-state.json"),
});
const browserSettingsStore = createBrowserSettingsStore({
  getFilePath: () => path.join(app.getPath("userData"), "browser-settings.json"),
});
const embeddedBrowser = createSessionBrowsers({
  getWindow: () => mainWindow,
  openExternal: (targetUrl) => shell.openExternal(targetUrl),
  getSettings: () => browserSettingsStore.getSettings(),
  getInitialUrl: (scope) => scope ? desktopStateStore.getState().sessionBrowserUrls[scope] : "",
  onUrlChange: (scope, url) => {
    if (!scope) return;
    const urls = desktopStateStore.getState().sessionBrowserUrls;
    if (urls[scope] !== url) desktopStateStore.updateState({ sessionBrowserUrls: { ...urls, [scope]: url } });
  },
  onZoomChange: (pageZoom) => browserSettingsStore.updateSettings({ pageZoom }),
});
const computerHost = createComputerHostController({
  getTempDir: () => path.join(
    vibeHarnessHomeLayout?.tempDir || path.join(app.getPath("userData"), "tmp"),
    "computer-use",
  ),
  getBunExecutable: resolveAgentBunExecutable,
  getLocale: currentHostLocale,
});
const browserHost = createBrowserHostController({
  requireAuth: true,
  scratchRoot: path.join(vibeHarnessHomeLayout?.tempDir || path.join(app.getPath("userData"), "tmp"), "browser-previews", randomUUID()),
  getWorkspaceRoot: () => workspaceRoot,
  getAgentGuest: () => embeddedBrowser.getAgentWebContents(),
  onAgentBrowserActivity: () => embeddedBrowser.revealForAgent(),
  openOAuthInEmbedded: (targetUrl) => {
    if (!browserSettingsStore.getSettings().useEmbeddedBrowserForOAuth) return false;
    void embeddedBrowser.openInEmbedded(targetUrl).catch((error) => {
      console.error("OAuth URL could not be opened in the embedded browser:", error);
    });
    return true;
  },
  onComputerCommand: (command) => computerHost.handleCommand(command),
  getOAuthBrowserLaunchConfig: () => {
    if (!userDataFallbackActive) return undefined;
    const profileDirectory = path.join(app.getPath("userData"), "oauth-browser-profile-v5");
    const temporaryDirectory = path.join(profileDirectory, "Temp");
    return { profileDirectory, temporaryDirectory };
  },
});

async function prepareWritableDataDirectories() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const previousUserData = previousDesktopUserData;
  process.env.VIBEHARNESS_HOME = vibeHarnessHomeLayout.home;
  applicationDataRoot = vibeHarnessHomeLayout.dataRoot;

  const legacyLocalData = path.join(
    process.env.XDG_DATA_HOME || process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"),
    "VibeHarness",
  );
  const legacyCacheData = path.join(root, ".vibeharness-cache", "data", "VibeHarness");
  const migrationMarker = path.join(vibeHarnessHomeLayout.home, ".legacy-vibeharness-home-migration-v1.json");
  const migration = await migrateLegacyDataOnce(
    legacyLocalData,
    vibeHarnessHomeLayout.vibeHarnessDataDir,
    migrationMarker,
  );
  const legacyCacheMigrationMarker = path.join(
    vibeHarnessHomeLayout.home,
    ".legacy-vibeharness-cache-data-migration-v1.json",
  );
  let cacheMigrationDecided = false;
  try {
    await readFile(legacyCacheMigrationMarker, "utf8");
    cacheMigrationDecided = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  let destinationHasData = false;
  try {
    destinationHasData = (await readdir(vibeHarnessHomeLayout.vibeHarnessDataDir)).length > 0;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const legacyCacheExists = existsSync(legacyCacheData);
  const importLegacyCache = shouldImportLegacyCache({
    primaryMigrationReason: migration.reason,
    destinationHasData,
    legacyCacheExists,
    cacheMigrationDecided,
  });
  const importedLegacyCache = importLegacyCache
    ? await copyDirectoryWithoutOverwriting(legacyCacheData, vibeHarnessHomeLayout.vibeHarnessDataDir)
    : false;
  if (!importLegacyCache && (migration.reason === "destination-already-populated" || migration.reason === "already-migrated")) {
    console.info("Keeping existing VIBEHARNESS_HOME data; legacy migration will not re-add removed sessions.");
  }
  if (legacyCacheExists && !cacheMigrationDecided
    && migration.reason !== "copy-failed"
    && (!importLegacyCache || importedLegacyCache)) {
    await writeFile(legacyCacheMigrationMarker, JSON.stringify({
      completedAt: new Date().toISOString(),
      action: importLegacyCache ? "copied-legacy-cache-once" : "kept-authoritative-destination",
    }), { flag: "wx" }).catch((error) => {
      if (error?.code !== "EEXIST") throw error;
    });
  }
  userDataFallbackActive = vibeHarnessHomeLayout.source !== "install-dir" && vibeHarnessHomeLayout.source !== "env";
  const userDataMigrationMarker = path.join(
    vibeHarnessHomeLayout.userDataDir,
    ".legacy-userdata-migration-v1.json",
  );
  let alreadyMigratedUserData = false;
  try {
    await readFile(userDataMigrationMarker, "utf8");
    alreadyMigratedUserData = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (!alreadyMigratedUserData) {
    await copyDirectoryWithoutOverwriting(
      path.join(root, ".vibeharness-cache", "desktop-data"),
      vibeHarnessHomeLayout.userDataDir,
    );
    await copyDirectoryWithoutOverwriting(previousUserData, vibeHarnessHomeLayout.userDataDir);
    await copyDirectoryWithoutOverwriting(
      path.join(app.getPath("appData"), "Electron"),
      vibeHarnessHomeLayout.userDataDir,
    );
    await mkdir(vibeHarnessHomeLayout.userDataDir, { recursive: true });
    await writeFile(userDataMigrationMarker, JSON.stringify({
      completedAt: new Date().toISOString(),
    }), { flag: "wx" }).catch((error) => {
      if (error?.code !== "EEXIST") throw error;
    });
  }
  console.info(`Using VIBEHARNESS_HOME (${vibeHarnessHomeLayout.source}): '${vibeHarnessHomeLayout.home}'.`);
}

function workspaceKey(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const match = findWorkspace(registeredWorkspaceDefs, value);
  if (match) return match.id;
  const trimmed = value.trim();
  if (/^[A-Za-z0-9_-]{8,128}$/.test(trimmed) && !/[\\/:.]/.test(trimmed)) {
    return trimmed;
  }
  const normalized = path.normalize(path.resolve(trimmed));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function resolveWorkspaceDefinition(idOrPath) {
  return findWorkspace(registeredWorkspaceDefs, idOrPath);
}

function workspaceRuntimeCwd(workspaceId) {
  const root = vibeHarnessHomeLayout?.dataRoot || app.getPath("userData");
  return path.join(root, "workspace-runtime", workspaceId);
}

async function syncWorkspaceFoldersToRunningServer(workspaceDef) {
  if (!workspaceDef) return;
  const entry = workspaceServers.get(workspaceDef.id);
  if (!entry || entry.child.exitCode !== null) return;
  await fetch(`${entry.url}/api/workspace/folders`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${agentHostToken}`,
    },
    body: JSON.stringify({
      name: workspaceDef.name,
      folders: workspaceDef.folders,
    }),
  }).catch((error) => {
    console.warn(`Could not sync workspace folders to server '${workspaceDef.id}':`, error);
  });
}

const appLogoPath = path.join(__dirname, "Renderer", "logo-vibe.png");
const desktopNotifications = createNativeNotificationController({
  Notification,
  getMainWindow: () => mainWindow,
  appLogoPath,
  onActivateSession: ({ sessionId, workspacePath }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send("vibeharness:focus-session", {
      sessionId,
      workspacePath,
    });
  },
});

function wallpaperDirectory() {
  return path.join(app.getPath("userData"), "VibeHarness", "wallpapers");
}

function wallpaperSettingsPath() {
  return path.join(wallpaperDirectory(), "settings.json");
}

function notificationSoundDirectory() {
  return path.join(app.getPath("userData"), "VibeHarness", "notification-sounds");
}

function notificationSoundSettingsPath() {
  return path.join(notificationSoundDirectory(), "settings.json");
}

async function loadWorkspaceRegistry() {
  workspaceRegistryPath = path.join(app.getPath("userData"), "workspaces.json");
  workspaceNamesPath = path.join(app.getPath("userData"), "workspace-names.json");
  const namesMap = await readWorkspaceNames().catch(() => ({}));
  try {
    const stored = JSON.parse(await readFile(workspaceRegistryPath, "utf8"));
    if (!Array.isArray(stored)) throw new TypeError("Workspace registry must contain an array.");
    registeredWorkspaceDefs = normalizeWorkspaceRegistry(stored, namesMap);
    registeredWorkspaces = registeredWorkspaceDefs.map((ws) => ws.id);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    registeredWorkspaceDefs = [];
    registeredWorkspaces = [];
  }
}

async function saveWorkspaceRegistry(nextDefs) {
  await mkdir(path.dirname(workspaceRegistryPath), { recursive: true });
  const temporaryPath = `${workspaceRegistryPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(nextDefs, null, 2), "utf8");
  await rename(temporaryPath, workspaceRegistryPath);
  registeredWorkspaceDefs = nextDefs;
  registeredWorkspaces = nextDefs.map((ws) => ws.id);
}

async function registerWorkspace(workspaceOrFolders) {
  if (typeof workspaceOrFolders === "string") {
    const existing = findWorkspace(registeredWorkspaceDefs, workspaceOrFolders);
    if (existing) return existing;
    const resolvedWorkspace = path.resolve(workspaceOrFolders);
    const entry = createWorkspaceEntry(registeredWorkspaceDefs, { folders: [{ path: resolvedWorkspace }] });
    await saveWorkspaceRegistry([...registeredWorkspaceDefs, entry]);
    return entry;
  }
  const entry = createWorkspaceEntry(registeredWorkspaceDefs, workspaceOrFolders);
  await saveWorkspaceRegistry([...registeredWorkspaceDefs, entry]);
  return entry;
}

async function readWorkspaceNames() {
  try {
    const stored = JSON.parse(await readFile(workspaceNamesPath, "utf8"));
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter((entry) =>
      typeof entry[0] === "string" && typeof entry[1] === "string",
    ));
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close((error) => {
        if (error) reject(error);
        else resolve(address.port);
      });
    });
  });
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Agent server exited with code ${child.exitCode}.`);
    }
    try {
      const response = await fetch(new URL("/healthz", url));
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Agent server did not become ready: ${String(lastError ?? "timeout")}`);
}

function resolveAgentBunExecutable() {
  if (process.env.VIBEHARNESS_BUN_EXECUTABLE) return process.env.VIBEHARNESS_BUN_EXECUTABLE;
  if (app.isPackaged && process.resourcesPath) {
    const bundled = path.join(
      process.resourcesPath,
      "bin",
      process.platform === "win32" ? "bun.exe" : "bun",
    );
    if (existsSync(bundled)) return bundled;
  }
  return "bun";
}

async function createAgentServer(workspaceIdOrPath) {
  const workspaceDef = resolveWorkspaceDefinition(workspaceIdOrPath)
    ?? createWorkspaceEntry(registeredWorkspaceDefs, {
      folders: [{ path: path.resolve(workspaceIdOrPath) }],
    });
  const primaryFolderPath = workspaceDef.folders[0].path;
  const runtimeCwd = workspaceRuntimeCwd(workspaceDef.id);
  await mkdir(runtimeCwd, { recursive: true });
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const bun = resolveAgentBunExecutable();
  const entry = path.join(root, "src", "server", "server.ts");
  const port = await availablePort();
  const mcpCredentials = await readMcpCredentialsForStartup(
    path.join(app.getPath("userData"), "mcp-credentials.enc"),
    process.env.VIBEHARNESS_CREDENTIALS_KEY,
  );
  const packagedMarketplace = app.isPackaged && process.resourcesPath
    ? path.join(process.resourcesPath, "resources", "marketplace")
    : undefined;
  const serverEnvironment = createTrustedAgentEnvironment(process.env, {
    ...(vibeHarnessHomeLayout ? { VIBEHARNESS_HOME: vibeHarnessHomeLayout.home } : {}),
    ...(packagedMarketplace && existsSync(packagedMarketplace) && !process.env.VIBEHARNESS_MARKETPLACE_DIR
      ? { VIBEHARNESS_MARKETPLACE_DIR: packagedMarketplace }
      : {}),
    ...(applicationDataRoot && applicationDataRoot !== (process.env.XDG_DATA_HOME || process.env.LOCALAPPDATA)
      ? {
          XDG_DATA_HOME: applicationDataRoot,
          XDG_CONFIG_HOME: applicationDataRoot,
          LOCALAPPDATA: applicationDataRoot,
        }
      : {}),
    VIBEHARNESS_MCP_CREDENTIALS: JSON.stringify(mcpCredentials),
    VIBEHARNESS_HOST_TOKEN: agentHostToken,
    HOST: "127.0.0.1",
    PORT: String(port),
    VIBEHARNESS_PROJECT_ROOT: root,
    ...(app.isPackaged && process.resourcesPath ? {
      VIBEHARNESS_TOOL_RUNTIME_ROOT: path.join(process.resourcesPath, "tool-runtimes"),
    } : {}),
    VIBEHARNESS_WORKSPACE_ROOT: primaryFolderPath,
    VIBEHARNESS_WORKSPACE_ID: workspaceDef.id,
    VIBEHARNESS_WORKSPACE_NAME: workspaceDef.name,
    VIBEHARNESS_WORKSPACE_FOLDERS: JSON.stringify(workspaceDef.folders),
    VIBEHARNESS_RUNTIME_TEMP_DIR: vibeHarnessHomeLayout?.tempDir || path.join(app.getPath("userData"), "runtime-tmp"),
    ...(vibeHarnessHomeLayout?.tempDir ? { TEMP: vibeHarnessHomeLayout.tempDir, TMP: vibeHarnessHomeLayout.tempDir } : {}),
    VIBEHARNESS_BROWSER_HOST: browserHost.baseUrl,
    VIBEHARNESS_BROWSER_HOST_TOKEN: browserHost.token,
  });
  // The trusted backend needs this host-provisioned key to decrypt provider
  // credentials. External MCP/LSP child processes filter it before spawning.

  const child = spawn(bun, [entry], {
    cwd: runtimeCwd,
    env: serverEnvironment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let startupOutput = "";
  const captureOutput = (label, chunk, destination) => {
    const text = chunk.toString();
    destination.write(chunk);
    startupOutput += `[${label}] ${text}`;
    if (startupOutput.length > 12_000) startupOutput = startupOutput.slice(-12_000);
  };
  const recentOutput = () => startupOutput.trim();
  child.stdout.on("data", (chunk) => captureOutput("stdout", chunk, process.stdout));
  child.stderr.on("data", (chunk) => captureOutput("stderr", chunk, process.stderr));
  child.once("error", (error) => {
    console.error(`Agent server failed to start: ${error.message}`);
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(url, child);
    const workspaceId = workspaceDef.id;
    console.info(`\u001b[32m✓ Agent service ready\u001b[0m ${workspaceId} (${primaryFolderPath}): ${url}`);
    const server = { child, url, workspace: workspaceId, lastUsedAt: Date.now(), retiring: false };
    child.once("exit", (code, signal) => {
      if (workspaceServers.get(workspaceKey(workspaceIdOrPath)) === server
        || workspaceServers.get(workspaceKey(workspaceId)) === server) {
        workspaceServers.delete(workspaceKey(workspaceIdOrPath));
        workspaceServers.delete(workspaceKey(workspaceId));
      }
      if (!server.retiring) {
        console.error(
          `Agent server for '${workspaceId}' exited (code ${code ?? "unknown"}${signal ? `, signal ${signal}` : ""}).`
          + (recentOutput() ? `\nRecent server output:\n${recentOutput()}` : ""),
        );
      }
    });
    return server;
  } catch (error) {
    child.kill();
    const detail = recentOutput();
    if (detail && error instanceof Error) {
      throw new Error(`${error.message}\nRecent server output:\n${detail}`, { cause: error });
    }
    throw error;
  }
}

async function updateRunningMcpCredentials(env) {
  const targets = new Map(workspaceServers);
  await Promise.all([...startingWorkspaceServers.values()].map(async (starting) => {
    try {
      const server = await starting;
      targets.set(workspaceKey(server.workspace), server);
    } catch {
      // The saved credentials are injected the next time this workspace starts.
    }
  }));
  const results = await Promise.all([...targets.values()].map(async (server) => {
    try {
      const response = await fetch(`${server.url}/api/mcp/credentials`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentHostToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ env }),
      });
      return response.ok;
    } catch {
      return false;
    }
  }));
  return results.every(Boolean);
}

async function createRendererServer() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const bun = process.env.VIBEHARNESS_BUN_EXECUTABLE || "bun";
  const vite = path.join(root, "node_modules", "vite", "bin", "vite.js");
  const config = path.join(root, "src", "client", "desktop", "vite.config.ts");
  const port = await availablePort();
  const rendererEnvironment = { ...process.env };
  delete rendererEnvironment.VIBEHARNESS_CREDENTIALS_KEY;
  delete rendererEnvironment.VIBEHARNESS_HOST_TOKEN;
  delete rendererEnvironment.VIBEHARNESS_MCP_CREDENTIALS;
  delete rendererEnvironment.VIBEHARNESS_BROWSER_HOST_TOKEN;
  const child = spawn(bun, [
    vite,
    "--config",
    config,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--strictPort",
    "--bypass-lock",
  ], {
    cwd: root,
    env: {
      ...rendererEnvironment,
      VIBEHARNESS_BACKEND_URL: workspaceGatewayUrl,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  child.once("error", (error) => {
    console.error(`Renderer dev server failed to start: ${error.message}`);
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(url, child);
    rendererServer = child;
    rendererUrl = url;
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function startWorkspaceGateway() {
  const activeGatewayRuns = new Set();
  workspaceGateway = http.createServer(async (request, response) => {
    if (typeof request.url !== "string" || !request.url.startsWith("/") || request.url.startsWith("//")) {
      response.writeHead(400);
      response.end("Invalid request URL.");
      return;
    }
    let requestUrl;
    try {
      requestUrl = new URL(request.url, "http://127.0.0.1");
    } catch {
      response.writeHead(400);
      response.end("Invalid request URL.");
      return;
    }

    const headerWorkspace = request.headers["x-vibeharness-workspace"];
    const queryWorkspace = requestUrl.searchParams.get("workspace");
    const requestedWorkspace = typeof headerWorkspace === "string"
      ? headerWorkspace
      : queryWorkspace ?? workspaceRoot;
    let routedWorkspaceKey = workspaceRoot ? workspaceKey(workspaceRoot) : "";
    let targetServerUrl = serverUrl;
    if (requestedWorkspace) {
      const targetDef = resolveWorkspaceDefinition(requestedWorkspace);
      if (!targetDef) {
        response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "The requested workspace is not registered." }));
        return;
      }
      routedWorkspaceKey = workspaceKey(targetDef.id);
      try {
        const routedServer = await getOrCreateWorkspaceServer(targetDef.id);
        targetServerUrl = routedServer.url;
      } catch (error) {
        response.writeHead(503, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({
          error: error instanceof Error ? error.message : "The workspace Agent server failed to start.",
        }));
        return;
      }
    }
    if (!targetServerUrl) {
      response.writeHead(503, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "Agent server is not available." }));
      return;
    }

    if (routedWorkspaceKey) {
      activeGatewaySockets.set(routedWorkspaceKey, (activeGatewaySockets.get(routedWorkspaceKey) ?? 0) + 1);
    }
    if (queryWorkspace !== null) requestUrl.searchParams.delete("workspace");
    const isSessionRun = request.method === "POST" && /^\/api\/sessions\/[^/]+\/run$/.test(requestUrl.pathname);
    let runToken = null;
    let releasedSocket = false;
    const finishGatewayRun = () => {
      if (!releasedSocket && routedWorkspaceKey) {
        releasedSocket = true;
        const remaining = (activeGatewaySockets.get(routedWorkspaceKey) ?? 1) - 1;
        if (remaining <= 0) activeGatewaySockets.delete(routedWorkspaceKey);
        else activeGatewaySockets.set(routedWorkspaceKey, remaining);
        const srv = workspaceServers.get(routedWorkspaceKey);
        if (srv) srv.lastUsedAt = Date.now();
      }
      if (!runToken) return;
      const token = runToken;
      runToken = null;
      if (activeGatewayRuns.delete(token) && activeGatewayRuns.size === 0) {
        void computerHost.handleCommand({ op: "session_exit" });
      }
    };
    if (isSessionRun) {
      computerHost.clearInterrupt();
      runToken = Symbol("gateway-run");
      activeGatewayRuns.add(runToken);
    }
    if (
      request.method === "POST"
      && (/^\/api\/sessions\/[^/]+\/abort$/.test(requestUrl.pathname) || requestUrl.pathname === "/api/runs/abort")
    ) {
      void computerHost.handleCommand({ op: "session_exit" });
    }
    const target = new URL(`${requestUrl.pathname}${requestUrl.search}`, targetServerUrl);
    const headers = { ...request.headers, host: target.host };
    delete headers["x-vibeharness-workspace"];

    const upstream = http.request(target, {
      method: request.method,
      headers,
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.once("end", finishGatewayRun);
      upstreamResponse.once("close", finishGatewayRun);
      upstreamResponse.once("error", (error) => {
        finishGatewayRun();
        // A renderer navigation/session switch closes its old stream on
        // purpose. Node reports that normal teardown as `aborted`/ECONNRESET;
        // don't log it as a server failure or destroy an already closed peer.
        if (!isExpectedGatewayAbort(error, request, response)) {
          console.error(`Workspace gateway response failed: ${error.message}`);
          if (!response.destroyed) response.destroy(error);
        }
      });
      upstreamResponse.pipe(response);
    });
    upstream.once("error", (error) => {
      finishGatewayRun();
      if (isExpectedGatewayAbort(error, request, response)) return;
      console.error(`Workspace gateway could not reach ${target.origin}: ${error.message}`);
      if (!response.headersSent) {
        response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "The active Agent server is unavailable." }));
      } else {
        response.destroy();
      }
    });
    request.once("aborted", () => {
      finishGatewayRun();
      upstream.destroy();
    });
    response.once("close", () => {
      finishGatewayRun();
      if (!response.writableEnded) upstream.destroy();
    });
    request.pipe(upstream);
  });

  await new Promise((resolveListen, reject) => {
    workspaceGateway.once("error", reject);
    workspaceGateway.listen(0, "127.0.0.1", () => {
      workspaceGateway.removeListener("error", reject);
      const address = workspaceGateway.address();
      if (!address || typeof address === "string") {
        reject(new Error("Workspace gateway did not bind to a TCP port."));
        return;
      }
      workspaceGatewayUrl = `http://127.0.0.1:${address.port}`;
      const reaper = setInterval(pruneIdleWorkspaceServers, 60_000);
      reaper.unref?.();
      workspaceGateway.once("close", () => clearInterval(reaper));
      resolveListen();
    });
  });
}

function isExpectedGatewayAbort(error, request, response) {
  const cancellation = error?.code === "ECONNRESET"
    || error?.code === "ERR_STREAM_PREMATURE_CLOSE"
    || error?.message === "aborted";
  return cancellation && (request.aborted || response.destroyed || response.writableEnded);
}

async function resolveStartupWorkspaceTarget() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  await loadWorkspaceRegistry();
  const savedDesktopState = desktopStateStore.getState();
  const resolvedStartup = resolveStartupWorkspace({
    explicitWorkspace: process.env.VIBEHARNESS_WORKSPACE_ROOT,
    projectRoot: root,
    savedWorkspace: savedDesktopState.activeWorkspace,
    registeredWorkspaces: registeredWorkspaceDefs.map((ws) => ws.legacyRoot ?? ws.id),
  });
  const matched = resolveWorkspaceDefinition(resolvedStartup)
    ?? resolveWorkspaceDefinition(savedDesktopState.activeWorkspace ?? "")
    ?? await registerWorkspace(resolvedStartup);
  workspaceRoot = matched.id;
  if (!process.env.VIBEHARNESS_WORKSPACE_ROOT) {
    desktopStateStore.setActiveWorkspace(workspaceRoot);
  }
  return workspaceRoot;
}

async function startAgentServer() {
  const targetWorkspace = await resolveStartupWorkspaceTarget();
  const server = await getOrCreateWorkspaceServer(targetWorkspace);
  serverUrl = server.url;
  return server;
}

function pruneIdleWorkspaceServers() {
  const uniqueServers = new Map();
  for (const server of workspaceServers.values()) {
    uniqueServers.set(workspaceKey(server.workspace), server);
  }
  if (uniqueServers.size <= MAX_WARM_WORKSPACE_SERVERS) return;
  const activeKey = workspaceRoot ? workspaceKey(workspaceRoot) : "";
  const now = Date.now();
  const candidates = [...uniqueServers.entries()]
    .filter(([key, server]) =>
      key !== activeKey
      && server.child.exitCode === null
      && !server.retiring
      && (activeGatewaySockets.get(key) ?? 0) === 0
      && now - server.lastUsedAt >= IDLE_WORKSPACE_SERVER_REAP_MS)
    .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
  let surplus = uniqueServers.size - MAX_WARM_WORKSPACE_SERVERS;
  for (const [key, server] of candidates) {
    if (surplus <= 0) break;
    server.retiring = true;
    workspaceServers.delete(key);
    try { server.child.kill(); } catch {}
    surplus -= 1;
  }
}

async function getOrCreateWorkspaceServer(workspace) {
  const key = workspaceKey(workspace);
  const existing = workspaceServers.get(key);
  if (existing && existing.child.exitCode === null) {
    existing.lastUsedAt = Date.now();
    return existing;
  }

  const inFlight = startingWorkspaceServers.get(key);
  if (inFlight) return inFlight;

  const starting = startWithCachedBundleRecovery(createAgentServer, workspace).then((server) => {
    server.lastUsedAt = Date.now();
    workspaceServers.set(key, server);
    pruneIdleWorkspaceServers();
    return server;
  }).finally(() => {
    if (startingWorkspaceServers.get(key) === starting) startingWorkspaceServers.delete(key);
  });
  startingWorkspaceServers.set(key, starting);
  return starting;
}

function prewarmWorkspaceServer(workspace) {
  const key = workspaceKey(workspace);
  const existing = workspaceServers.get(key);
  if (existing && existing.child.exitCode === null) {
    existing.lastUsedAt = Date.now();
    return false;
  }
  if (existing) workspaceServers.delete(key);
  if (startingWorkspaceServers.has(key)) return false;
  if (workspaceServers.size >= MAX_WARM_WORKSPACE_SERVERS) return false;
  void getOrCreateWorkspaceServer(workspace).catch((error) => {
    console.warn(`Could not prewarm Agent server for '${workspace}':`, error);
  });
  return true;
}

// Start workspace servers on demand when activated instead of spawning background
// Bun/MCP/watcher process trees for every registered workspace at boot.
const STARTUP_PREWARM_LIMIT = 0;
const STARTUP_PREWARM_CONCURRENCY = 1;

function prewarmRegisteredWorkspacesInBackground() {
  const activeKey = workspaceKey(workspaceRoot);
  const targets = registeredWorkspaces
    .filter((ws) => workspaceKey(ws) !== activeKey)
    .slice(0, STARTUP_PREWARM_LIMIT);
  if (targets.length === 0) return;

  let index = 0;
  const workers = Array.from(
    { length: Math.min(STARTUP_PREWARM_CONCURRENCY, targets.length) },
    async () => {
      while (index < targets.length) {
        const ws = targets[index++];
        const key = workspaceKey(ws);
        if (workspaceServers.has(key) || startingWorkspaceServers.has(key)) continue;
        try {
          await getOrCreateWorkspaceServer(ws);
        } catch (error) {
          console.warn(`Could not prewarm Agent server for '${ws}':`, error);
        }
      }
    },
  );
  void Promise.all(workers);
}

async function prewarmWorkspace(event, workspacePath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can prewarm a workspace.");
  }
  if (typeof workspacePath !== "string" || !workspacePath.trim()) return { started: false };
  const resolvedWorkspace = path.resolve(workspacePath.trim());
  if (!registeredWorkspaces.some(
    (registered) => workspaceKey(registered) === workspaceKey(resolvedWorkspace),
  )) {
    return { started: false };
  }
  return { started: prewarmWorkspaceServer(resolvedWorkspace) };
}

async function changeWorkspace(nextWorkspaceIdOrPath) {
  const activationSequence = ++workspaceActivationSequence;
  let targetDef = resolveWorkspaceDefinition(nextWorkspaceIdOrPath);
  if (!targetDef) {
    const resolvedWorkspace = path.resolve(nextWorkspaceIdOrPath);
    const workspaceInfo = await stat(resolvedWorkspace);
    if (!workspaceInfo.isDirectory()) {
      throw new Error(translateHost(currentHostLocale(), "workspace.notDirectory"));
    }
    targetDef = await registerWorkspace(resolvedWorkspace);
  }
  const targetId = targetDef.id;
  const sameWorkspace = targetId === workspaceKey(workspaceRoot);
  if (sameWorkspace) {
    workspaceRoot = targetId;
    desktopStateStore.setActiveWorkspace(targetId);
    if (activationSequence !== workspaceActivationSequence) {
      return {
        cancelled: true,
        workspace: workspaceRoot,
        workspaces: registeredWorkspaces,
        workspaceDefinitions: registeredWorkspaceDefs,
      };
    }
    const startingServer = getOrCreateWorkspaceServer(targetId);
    void startingServer.then((server) => {
      if (activationSequence === workspaceActivationSequence
        && workspaceKey(workspaceRoot) === targetId) {
        serverUrl = server.url;
      }
    }).catch((error) => {
      console.error(`Could not restart Agent server for '${targetId}':`, error);
    });
    return {
      cancelled: false,
      workspace: workspaceRoot,
      workspaces: registeredWorkspaces,
      workspaceDefinitions: registeredWorkspaceDefs,
    };
  }

  if (activationSequence !== workspaceActivationSequence) {
    return {
      cancelled: true,
      workspace: workspaceRoot,
      workspaces: registeredWorkspaces,
      workspaceDefinitions: registeredWorkspaceDefs,
    };
  }

  // Switch the visible workspace before the cold Agent server finishes booting.
  // The gateway starts or joins that server on the first workspace API request.
  workspaceRoot = targetId;
  desktopStateStore.setActiveWorkspace(targetId);
  const startingServer = getOrCreateWorkspaceServer(targetId);
  void startingServer.then((nextServer) => {
    if (activationSequence === workspaceActivationSequence
      && workspaceKey(workspaceRoot) === targetId) {
      serverUrl = nextServer.url;
    }
  }).catch((error) => {
    console.error(`Could not start Agent server for '${targetId}':`, error);
  });
  return {
    cancelled: false,
    workspace: workspaceRoot,
    workspaces: registeredWorkspaces,
    workspaceDefinitions: registeredWorkspaceDefs,
    starting: true,
  };
}

async function selectWorkspace(event) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can select a workspace.");
  }
  if (!mainWindow) return { cancelled: true, workspace: workspaceRoot };
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: translateHost(currentHostLocale(), "workspace.selectTitle"),
    properties: ["openDirectory", "createDirectory"],
  });
  if (selection.canceled || !selection.filePaths[0]) {
    return { cancelled: true, workspace: workspaceRoot };
  }
  return changeWorkspace(selection.filePaths[0]);
}

async function addWorkspace(event) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can add a workspace.");
  }
  if (!mainWindow) return { cancelled: true, workspaces: registeredWorkspaces, workspaceDefinitions: registeredWorkspaceDefs };
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: translateHost(currentHostLocale(), "workspace.addTitle"),
    properties: ["openDirectory", "createDirectory"],
  });
  if (selection.canceled || !selection.filePaths[0]) {
    return { cancelled: true, workspaces: registeredWorkspaces, workspaceDefinitions: registeredWorkspaceDefs };
  }
  const selectedFolder = path.resolve(selection.filePaths[0]);
  const workspaceInfo = await stat(selectedFolder);
  if (!workspaceInfo.isDirectory()) {
    throw new Error(translateHost(currentHostLocale(), "workspace.notDirectory"));
  }
  const entry = await registerWorkspace(selectedFolder);
  return {
    cancelled: false,
    workspace: entry.id,
    workspaceDefinition: entry,
    workspaces: registeredWorkspaces,
    workspaceDefinitions: registeredWorkspaceDefs,
  };
}

async function addWorkspaceFolder(event, workspaceIdOrPath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can add a folder to a workspace.");
  }
  const target = resolveWorkspaceDefinition(workspaceIdOrPath);
  if (!target) throw new Error("Workspace not found.");
  if (!mainWindow) {
    return { cancelled: true, workspace: target, workspaces: registeredWorkspaceDefs };
  }
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: translateHost(currentHostLocale(), "workspace.addTitle"),
    properties: ["openDirectory", "createDirectory"],
  });
  if (selection.canceled || !selection.filePaths[0]) {
    return { cancelled: true, workspace: target, workspaces: registeredWorkspaceDefs };
  }
  const selectedFolder = path.resolve(selection.filePaths[0]);
  const folderInfo = await stat(selectedFolder);
  if (!folderInfo.isDirectory()) {
    throw new Error(translateHost(currentHostLocale(), "workspace.notDirectory"));
  }
  const { workspace: updated, registry } = addFolderToWorkspace(
    registeredWorkspaceDefs,
    target.id,
    { path: selectedFolder },
  );
  await saveWorkspaceRegistry(registry);
  await syncWorkspaceFoldersToRunningServer(updated);
  return {
    cancelled: false,
    workspace: updated,
    workspaces: registeredWorkspaceDefs,
  };
}

async function removeWorkspaceFolder(event, workspaceIdOrPath, folderIdOrPath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can remove a folder from a workspace.");
  }
  const target = resolveWorkspaceDefinition(workspaceIdOrPath);
  if (!target) throw new Error("Workspace not found.");
  const { workspace: updated, registry } = removeFolderFromWorkspace(
    registeredWorkspaceDefs,
    target.id,
    folderIdOrPath,
  );
  await saveWorkspaceRegistry(registry);
  await syncWorkspaceFoldersToRunningServer(updated);
  return {
    workspace: updated,
    workspaces: registeredWorkspaceDefs,
  };
}

async function removeWorkspace(event, workspaceIdOrPath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can remove a workspace.");
  }
  if (typeof workspaceIdOrPath !== "string" || !workspaceIdOrPath.trim()) {
    throw new TypeError("Workspace path must be a non-empty string.");
  }
  const target = resolveWorkspaceDefinition(workspaceIdOrPath);
  if (!target) throw new Error("Only a registered workspace can be removed.");
  if (target.id === workspaceKey(workspaceRoot)) {
    throw new Error("Switch to another workspace before removing this one from the list.");
  }

  const previous = registeredWorkspaceDefs;
  const next = registeredWorkspaceDefs.filter((item) => item.id !== target.id);
  const names = await readWorkspaceNames();
  for (const key of Object.keys(names)) {
    if (key === target.id || (target.legacyRoot && workspaceKey(key) === target.id)) {
      delete names[key];
    }
  }
  await mkdir(path.dirname(workspaceRegistryPath), { recursive: true });
  const registryTemporaryPath = `${workspaceRegistryPath}.${process.pid}.${randomUUID()}.tmp`;
  const namesTemporaryPath = `${workspaceNamesPath}.${process.pid}.${randomUUID()}.tmp`;
  let registryCommitted = false;
  try {
    await Promise.all([
      writeFile(registryTemporaryPath, JSON.stringify(next, null, 2), "utf8"),
      writeFile(namesTemporaryPath, JSON.stringify(names, null, 2), "utf8"),
    ]);
    await rename(registryTemporaryPath, workspaceRegistryPath);
    registryCommitted = true;
    registeredWorkspaceDefs = next;
    registeredWorkspaces = next.map((ws) => ws.id);
    await rename(namesTemporaryPath, workspaceNamesPath);
  } catch (error) {
    if (registryCommitted) {
      const rollbackPath = `${workspaceRegistryPath}.${process.pid}.${randomUUID()}.rollback`;
      try {
        await writeFile(rollbackPath, JSON.stringify(previous, null, 2), "utf8");
        await rename(rollbackPath, workspaceRegistryPath);
        registeredWorkspaceDefs = previous;
        registeredWorkspaces = previous.map((ws) => ws.id);
      } finally {
        await unlink(rollbackPath).catch(() => undefined);
      }
    }
    throw error;
  } finally {
    await Promise.all([
      unlink(registryTemporaryPath).catch(() => undefined),
      unlink(namesTemporaryPath).catch(() => undefined),
    ]);
  }
  return {
    removed: true,
    workspaces: registeredWorkspaces,
    workspaceDefinitions: registeredWorkspaceDefs,
    workspaceNames: Object.fromEntries(registeredWorkspaceDefs.map((ws) => [ws.id, ws.name])),
  };
}

const WORKSPACE_SESSION_HEADER_BYTES = 64 * 1024;

async function readWorkspaceSessionHeader(filePath) {
  const file = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(WORKSPACE_SESSION_HEADER_BYTES);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

function readJsonStringProperty(source, property) {
  const match = new RegExp(`"${property}"\\s*:\\s*("(?:\\\\.|[^"\\\\])*")`).exec(source);
  if (!match) return undefined;
  try {
    return JSON.parse(match[1]);
  } catch {
    return undefined;
  }
}

function readWorkspaceSessionPreview(header) {
  const match = /"role"\s*:\s*"user"[\s\S]{0,256}?"content"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(header);
  if (!match) return "";
  try {
    return JSON.parse(`"${match[1]}"`).slice(0, 120);
  } catch {
    return "";
  }
}

async function listWorkspaceSessions(event, workspaceIdOrPath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can list workspace sessions.");
  }
  if (typeof workspaceIdOrPath !== "string" || !workspaceIdOrPath.trim()) {
    // Renderer startup and stale workspaces can race the first registry read.
    // An empty path has no sessions; treating it as an empty result is safer
    // than surfacing an IPC exception from a background sidebar refresh.
    return [];
  }
  const target = resolveWorkspaceDefinition(workspaceIdOrPath);
  if (!target) {
    throw new Error("Only a registered workspace can be opened.");
  }
  const dataRoot = applicationDataRoot
    ?? process.env.XDG_DATA_HOME
    ?? process.env.LOCALAPPDATA
    ?? path.join(homedir(), ".local", "share");
  const applicationRoot = path.resolve(process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath());
  const legacyAppId = createHash("sha256")
    .update(process.platform === "win32" ? applicationRoot.toLowerCase() : applicationRoot)
    .digest("hex")
    .slice(0, 24);
  const sessionsDirectory = target.id === legacyAppId && target.folders.length === 1 && target.folders[0].path === applicationRoot
    ? path.join(dataRoot, "VibeHarness", "sessions")
    : path.join(dataRoot, "VibeHarness", "workspaces", target.id, "sessions");

  let files;
  try {
    files = await readdir(sessionsDirectory);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const sessionEntries = await Promise.all(files
    .filter((name) => /^[a-f0-9]{64}\.(?:jsonl|json)$/.test(name))
    .map(async (name) => {
      try {
        return {
          key: name.slice(0, 64),
          name,
          modifiedAt: (await stat(path.join(sessionsDirectory, name))).mtimeMs,
        };
      } catch {
        return undefined;
      }
    }));
  const dedupedByKey = new Map();
  for (const entry of sessionEntries) {
    if (!entry) continue;
    const prev = dedupedByKey.get(entry.key);
    if (!prev || entry.modifiedAt > prev.modifiedAt
      || (entry.modifiedAt === prev.modifiedAt && entry.name.endsWith(".jsonl"))) {
      dedupedByKey.set(entry.key, entry);
    }
  }
  const sessionFiles = [...dedupedByKey.values()]
    .sort((left, right) => right.modifiedAt - left.modifiedAt)
    .slice(0, 100);
  return Promise.all(sessionFiles.map(async ({ name, modifiedAt }) => {
    try {
      const header = await readWorkspaceSessionHeader(path.join(sessionsDirectory, name));
      const id = readJsonStringProperty(header, "id");
      const createdAt = readJsonStringProperty(header, "createdAt");
      let updatedAt = readJsonStringProperty(header, "updatedAt");
      if (typeof id !== "string" || typeof createdAt !== "string"
        || typeof updatedAt !== "string" || id.startsWith("subagent-")) return undefined;
      if (name.endsWith(".jsonl")) {
        const headerUpdatedMs = Date.parse(updatedAt);
        if (!Number.isFinite(headerUpdatedMs) || modifiedAt > headerUpdatedMs) {
          updatedAt = new Date(modifiedAt).toISOString();
        }
      }
      const metadataPath = path.join(
        sessionsDirectory,
        `${createHash("sha256").update(id).digest("hex")}.meta.json`,
      );
      let title;
      try {
        const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
        if (typeof metadata?.title === "string" && metadata.title.trim()) title = metadata.title.trim();
      } catch {
        // Older sessions do not have a separate title file.
      }
      return {
        id,
        createdAt,
        updatedAt,
        ...(title ? { title } : {}),
        preview: readWorkspaceSessionPreview(header),
      };
    } catch {
      return undefined;
    }
  })).then((sessions) => sessions.filter((item) => item !== undefined)
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)));
}

async function activateWorkspace(event, workspacePath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can activate a workspace.");
  }
  if (typeof workspacePath !== "string" || workspacePath.trim().length === 0) {
    throw new TypeError("Workspace path must be a non-empty string.");
  }
  return changeWorkspace(workspacePath);
}

function exposeWindowControls() {
  const terminalSenderIsTrusted = (event) => event.sender === mainWindow?.webContents;
  ipcMain.handle("vibeharness:terminal-create", (event, options = {}) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Only the VibeHarness window can open a terminal.");
    const activeDef = resolveWorkspaceDefinition(workspaceRoot);
    const defaultCwd = activeDef?.folders[0]?.path || workspaceRoot;
    const cwd = typeof options.cwd === "string" && options.cwd.trim() ? path.resolve(options.cwd) : defaultCwd;
    const allowed = registeredWorkspaceDefs.some((ws) => workspaceContainsPath(ws, cwd));
    if (!allowed) throw new Error(translateHost(currentHostLocale(), "terminal.workspaceOnly"));
    return terminalSessions.create({ cwd, cols: options.cols, rows: options.rows });
  });
  ipcMain.handle("vibeharness:terminal-write", (event, id, data) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Only the VibeHarness window can write to a terminal.");
    terminalSessions.write(id, data);
  });
  ipcMain.handle("vibeharness:terminal-resize", (event, id, cols, rows) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Only the VibeHarness window can resize a terminal.");
    terminalSessions.resize(id, cols, rows);
  });
  ipcMain.handle("vibeharness:terminal-kill", (event, id) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Only the VibeHarness window can close a terminal.");
    return terminalSessions.kill(id);
  });
  ipcMain.handle("vibeharness:browser-navigate", (event, url) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.navigate(url);
  });
  ipcMain.handle("vibeharness:browser-scope", (event, scope) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.setScope(scope);
  });
  ipcMain.handle("vibeharness:browser-release-scope", (event, scope) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    if (typeof scope !== "string" || !scope || scope.length > 128) return;
    embeddedBrowser.releaseScope(scope);
    const urls = { ...desktopStateStore.getState().sessionBrowserUrls };
    if (scope in urls) {
      delete urls[scope];
      desktopStateStore.updateState({ sessionBrowserUrls: urls });
    }
  });
  ipcMain.handle("vibeharness:browser-back", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.back();
  });
  ipcMain.handle("vibeharness:browser-forward", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.forward();
  });
  ipcMain.handle("vibeharness:browser-reload", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.reload();
  });
  ipcMain.handle("vibeharness:browser-set-bounds", (event, bounds) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.setBounds(bounds);
  });
  ipcMain.handle("vibeharness:browser-set-zoom", (event, zoomFactor) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.setZoom(zoomFactor);
  });
  ipcMain.handle("vibeharness:browser-get-state", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.getState();
  });
  ipcMain.handle("vibeharness:browser-open-external", (event, url) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.openInExternal(url);
  });
  ipcMain.handle("vibeharness:browser-open-embedded", (event, url) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.openInEmbedded(url);
  });
  ipcMain.handle("vibeharness:browser-home", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.home();
  });
  ipcMain.handle("vibeharness:browser-get-settings", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return browserSettingsStore.getSettings();
  });
  ipcMain.handle("vibeharness:browser-update-settings", (event, patch) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    const next = browserSettingsStore.updateSettings(patch);
    embeddedBrowser.applySettingsChange();
    return next;
  });
  ipcMain.handle("vibeharness:browser-list-cookies", (event, filter) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.listCookies(filter);
  });
  ipcMain.handle("vibeharness:browser-clear-cookies", (event, domain) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.clearCookies(domain);
  });
  ipcMain.handle("vibeharness:browser-clear-storage", (event) => {
    if (!terminalSenderIsTrusted(event)) throw new Error("Untrusted window.");
    return embeddedBrowser.clearStorage();
  });
  ipcMain.handle("vibeharness:notify-agent-run-ended", (event, payload) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can create Agent notifications.");
    }
    if (!payload || typeof payload !== "object"
      || typeof payload.sessionId !== "string" || !payload.sessionId.trim()
      || typeof payload.workspacePath !== "string" || !payload.workspacePath.trim()
      || !["completed", "failed", "budget_exhausted", "aborted"].includes(payload.status)) {
      throw new TypeError("A session, workspace, and terminal Agent status are required.");
    }
    const resolvedDef = resolveWorkspaceDefinition(payload.workspacePath);
    if (!resolvedDef) {
      return false;
    }

    const locale = currentHostLocale();
    const bodyByStatus = {
      completed: translateHost(locale, "notify.completed"),
      failed: translateHost(locale, "notify.failed"),
      budget_exhausted: translateHost(locale, "notify.failed"),
      aborted: translateHost(locale, "notify.aborted"),
    };
    const title = typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim().slice(0, 80)
      : "VibeHarness";
    const body = typeof payload.body === "string" && payload.body.trim()
      ? payload.body.trim().slice(0, 200)
      : bodyByStatus[payload.status];
    return desktopNotifications.show({
      sessionId: payload.sessionId,
      workspacePath: resolvedDef.id,
      title,
      body,
    });
  });
  ipcMain.handle("vibeharness:select-workspace", selectWorkspace);
  ipcMain.handle("vibeharness:add-workspace", addWorkspace);
  ipcMain.handle("vibeharness:remove-workspace", removeWorkspace);
  ipcMain.handle("vibeharness:list-workspace-sessions", listWorkspaceSessions);
  ipcMain.handle("vibeharness:set-mcp-credentials", async (event, input) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can configure MCP credentials.");
    }
    if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).length === 0
      || Object.entries(input).some(([name, value]) => !isMcpCredentialName(name)
        || (value !== null && (typeof value !== "string" || !value.trim() || value.length > 10_000)))) {
      throw new TypeError("Valid MCP environment variable credentials are required.");
    }

    await ensureCredentialsKey({
      safeStorage,
      keyPath: path.join(app.getPath("userData"), "credential-key.enc"),
      platform: process.platform,
    });
    await updateMcpCredentials(
      path.join(app.getPath("userData"), "mcp-credentials.enc"),
      input,
      process.env.VIBEHARNESS_CREDENTIALS_KEY,
    );
    const reloaded = await updateRunningMcpCredentials(input);
    return {
      ok: true,
      reloaded,
      ...(reloaded ? {} : { warning: translateHost(currentHostLocale(), "mcp.reconnectWarning") }),
    };
  });
  ipcMain.handle("vibeharness:select-composer-attachments", async (event, kind) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can select composer attachments.");
    }
    if (kind !== "files" && kind !== "folder") {
      throw new TypeError("Composer attachment kind must be files or folder.");
    }
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: translateHost(currentHostLocale(), kind === "folder" ? "dialog.addFolder" : "dialog.uploadAttachment"),
      properties: kind === "folder" ? ["openDirectory"] : ["openFile", "multiSelections"],
    });
    return { cancelled: selection.canceled, paths: selection.canceled ? [] : selection.filePaths };
  });
  ipcMain.on("vibeharness:startup-wallpaper", (event) => {
    if (event.sender !== mainWindow?.webContents) {
      event.returnValue = null;
      return;
    }
    event.returnValue = readWallpaperSettings(wallpaperSettingsPath());
  });
  ipcMain.handle("vibeharness:import-wallpapers", async (event, kind) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can import wallpapers.");
    }
    if (kind !== "image" && kind !== "video") {
      throw new TypeError("Wallpaper kind must be image or video.");
    }
    const locale = currentHostLocale();
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: translateHost(locale, kind === "image" ? "dialog.selectWallpaperImage" : "dialog.selectWallpaperVideo"),
      properties: ["openFile", "multiSelections"],
      filters: [{
        name: translateHost(locale, kind === "image" ? "dialog.imageFilter" : "dialog.videoFilter"),
        extensions: WALLPAPER_EXTENSIONS[kind],
      }],
    });
    if (selection.canceled || selection.filePaths.length === 0) {
      return { canceled: true, wallpaper: readWallpaperSettings(wallpaperSettingsPath()) };
    }

    const result = await importWallpapers({
      directory: wallpaperDirectory(),
      sourcePaths: selection.filePaths,
      kind,
      current: readWallpaperSettings(wallpaperSettingsPath()),
    });
    const wallpaper = await writeWallpaperSettings(wallpaperSettingsPath(), result.wallpaper);
    return { canceled: false, imported: result.imported, wallpaper };
  });
  ipcMain.handle("vibeharness:update-wallpaper", async (event, patch) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can update wallpaper settings.");
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new TypeError("Wallpaper settings patch must be an object.");
    }
    const current = readWallpaperSettings(wallpaperSettingsPath());
    if (!current) throw new Error("Import a wallpaper before changing wallpaper settings.");
    const next = {
      ...current,
      ...patch,
      carousel: patch.carousel && typeof patch.carousel === "object"
        ? { ...current.carousel, ...patch.carousel }
        : current.carousel,
    };
    return writeWallpaperSettings(wallpaperSettingsPath(), next);
  });
  ipcMain.handle("vibeharness:remove-wallpaper", async (event, fileName) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can remove wallpapers.");
    }
    const current = readWallpaperSettings(wallpaperSettingsPath());
    const wallpaper = await removeWallpaper({
      directory: wallpaperDirectory(),
      fileName,
      current,
    });
    return writeWallpaperSettings(wallpaperSettingsPath(), wallpaper);
  });
  ipcMain.on("vibeharness:startup-notification-sound", (event) => {
    if (event.sender !== mainWindow?.webContents) {
      event.returnValue = null;
      return;
    }
    event.returnValue = readNotificationSoundSettings(notificationSoundSettingsPath());
  });
  ipcMain.handle("vibeharness:get-notification-sound", (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can read notification sound settings.");
    }
    return readNotificationSoundSettings(notificationSoundSettingsPath());
  });
  ipcMain.handle("vibeharness:import-notification-sound", async (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can import a notification sound.");
    }
    const locale = currentHostLocale();
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: translateHost(locale, "dialog.selectNotificationSound"),
      properties: ["openFile"],
      filters: [{
        name: translateHost(locale, "dialog.audioFilter"),
        extensions: NOTIFICATION_SOUND_EXTENSIONS,
      }],
    });
    if (selection.canceled || selection.filePaths.length === 0) {
      return {
        canceled: true,
        settings: readNotificationSoundSettings(notificationSoundSettingsPath()),
      };
    }
    const next = await importNotificationSound({
      directory: notificationSoundDirectory(),
      sourcePath: selection.filePaths[0],
      current: readNotificationSoundSettings(notificationSoundSettingsPath()),
    });
    const settings = await writeNotificationSoundSettings(notificationSoundSettingsPath(), next);
    return { canceled: false, settings };
  });
  ipcMain.handle("vibeharness:update-notification-sound", async (event, patch) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can update notification sound settings.");
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new TypeError("Notification sound settings patch must be an object.");
    }
    const current = readNotificationSoundSettings(notificationSoundSettingsPath());
    return writeNotificationSoundSettings(notificationSoundSettingsPath(), {
      ...current,
      ...patch,
    });
  });
  ipcMain.handle("vibeharness:reset-notification-sound", async (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can reset notification sound settings.");
    }
    const current = readNotificationSoundSettings(notificationSoundSettingsPath());
    const next = await resetNotificationSound({
      directory: notificationSoundDirectory(),
      current,
    });
    return writeNotificationSoundSettings(notificationSoundSettingsPath(), next);
  });
  ipcMain.handle("vibeharness:select-extension-source", async (event, kind) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can import an extension.");
    }
    if (kind !== "file" && kind !== "directory") {
      throw new TypeError("Extension source selection must be a file or directory.");
    }
    const locale = currentHostLocale();
    const selection = await dialog.showOpenDialog(mainWindow, kind === "directory"
      ? {
        title: translateHost(locale, "dialog.selectPluginDir"),
        properties: ["openDirectory"],
      }
      : {
        title: translateHost(locale, "dialog.selectPluginFile"),
        properties: ["openFile"],
        filters: [{ name: translateHost(locale, "dialog.pluginFilter"), extensions: ["ts", "mts", "js", "mjs", "cjs"] }],
      });
    return {
      cancelled: selection.canceled,
      sourcePath: selection.filePaths[0],
    };
  });
  ipcMain.handle("vibeharness:select-skill-source", async (event, kind) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can import a Skill.");
    }
    if (kind !== "file" && kind !== "directory") {
      throw new TypeError("Skill source selection must be a file or directory.");
    }
    const locale = currentHostLocale();
    const selection = await dialog.showOpenDialog(mainWindow, kind === "directory"
      ? {
        title: translateHost(locale, "dialog.selectSkillDir"),
        properties: ["openDirectory"],
      }
      : {
        title: translateHost(locale, "dialog.selectSkillFile"),
        properties: ["openFile"],
        filters: [{ name: translateHost(locale, "dialog.skillFilter"), extensions: ["md"] }],
      });
    return {
      cancelled: selection.canceled,
      sourcePath: selection.filePaths[0],
    };
  });
  ipcMain.handle("vibeharness:activate-workspace", activateWorkspace);
  ipcMain.handle("vibeharness:prewarm-workspace", prewarmWorkspace);
  ipcMain.handle("vibeharness:list-workspaces", (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can list workspaces.");
    }
    return registeredWorkspaces;
  });
  ipcMain.handle("vibeharness:list-workspace-definitions", (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can list workspace definitions.");
    }
    return registeredWorkspaceDefs;
  });
  ipcMain.handle("vibeharness:add-workspace-folder", addWorkspaceFolder);
  ipcMain.handle("vibeharness:remove-workspace-folder", removeWorkspaceFolder);
  ipcMain.handle("vibeharness:get-workspace-names", async (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can read workspace names.");
    }
    const storedNames = await readWorkspaceNames();
    return Object.fromEntries(
      registeredWorkspaceDefs.map((ws) => [ws.id, storedNames[ws.id] || ws.name]),
    );
  });
  ipcMain.handle("vibeharness:set-workspace-name", async (event, workspace, name) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can update workspace names.");
    }
    if (typeof workspace !== "string" || typeof name !== "string") {
      throw new TypeError("Workspace and display name must be strings.");
    }
    const target = resolveWorkspaceDefinition(workspace);
    if (!target) {
      throw new Error("Only a registered workspace can be renamed.");
    }
    const { workspace: updated, registry } = renameWorkspaceEntry(
      registeredWorkspaceDefs,
      target.id,
      name,
    );
    await saveWorkspaceRegistry(registry);
    const names = await readWorkspaceNames();
    names[updated.id] = updated.name;
    await mkdir(path.dirname(workspaceNamesPath), { recursive: true });
    const temporaryPath = `${workspaceNamesPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(names, null, 2), "utf8");
    await rename(temporaryPath, workspaceNamesPath);
    await syncWorkspaceFoldersToRunningServer(updated);
    return Object.fromEntries(
      registeredWorkspaceDefs.map((ws) => [ws.id, ws.name]),
    );
  });
  ipcMain.handle("vibeharness:reveal-workspace", async (event, requestedWorkspace, requestedFolderPath) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can open the workspace directory.");
    }
    const target = resolveWorkspaceDefinition(requestedWorkspace ?? workspaceRoot);
    if (target) {
      const folderPath = typeof requestedFolderPath === "string" && requestedFolderPath.trim()
        ? path.resolve(requestedFolderPath)
        : target.folders[0]?.path;
      if (!folderPath || !workspaceContainsPath(target, folderPath)) {
        throw new Error("Only a registered workspace folder can be opened.");
      }
      return shell.openPath(folderPath);
    }
    const fallbackPath = typeof requestedWorkspace === "string" && requestedWorkspace.trim()
      ? path.resolve(requestedWorkspace)
      : "";
    if (!fallbackPath || !registeredWorkspaceDefs.some((ws) => workspaceContainsPath(ws, fallbackPath))) {
      throw new Error("Only a registered workspace can be opened.");
    }
    return shell.openPath(fallbackPath);
  });
  ipcMain.handle("vibeharness:save-session-export", async (event, input) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can export a conversation.");
    }
    if (typeof input?.content !== "string" || Buffer.byteLength(input.content, "utf8") > 20_000_000) {
      throw new Error("Conversation export must be smaller than 20 MB.");
    }

    const requestedName = typeof input.filename === "string" ? input.filename : "conversation.md";
    const safeName = requestedName
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
      .replace(/[. ]+$/g, "")
      .slice(0, 120) || "conversation.md";
    const filename = safeName.toLowerCase().endsWith(".md")
      ? safeName
      : `${safeName}.md`;
    const selection = await dialog.showSaveDialog(mainWindow, {
      title: translateHost(currentHostLocale(), "dialog.exportChat"),
      defaultPath: filename,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (selection.canceled || !selection.filePath) return { cancelled: true };

    await writeFile(selection.filePath, input.content, "utf8");
    return { cancelled: false, filePath: selection.filePath };
  });
  ipcMain.on("vibeharness:renderer-state-get", (event) => {
    event.returnValue = { ...currentRendererState() };
  });
  ipcMain.on("vibeharness:renderer-state-set", (event, payload) => {
    if (event.sender !== mainWindow?.webContents) return;
    const next = { ...currentRendererState() };
    if (payload?.clear === true) {
      scheduleRendererStateSave({});
      return;
    }
    if (typeof payload?.removeKey === "string" && payload.removeKey) {
      delete next[payload.removeKey];
      scheduleRendererStateSave(next);
      return;
    }
    if (typeof payload?.key === "string" && payload.key && typeof payload?.value === "string") {
      next[payload.key] = payload.value;
      scheduleRendererStateSave(next);
    }
  });
  ipcMain.on("vibeharness:renderer-state-flush", (event) => {
    if (event.sender === mainWindow?.webContents) flushRendererState();
    event.returnValue = true;
  });
  ipcMain.handle("vibeharness:window-state", () => ({
    maximized: mainWindow?.isMaximized() ?? false,
  }));
  ipcMain.on("vibeharness:window-control", (event, action) => {
    if (event.sender !== mainWindow?.webContents) return;
    if (action === "minimize") mainWindow.minimize();
    if (action === "toggle-maximize") {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    }
    if (action === "close") mainWindow.close();
  });
}

async function createWindow() {
  const savedBounds = clampWindowBounds(
    desktopStateStore.getState().windowBounds,
    screen.getAllDisplays(),
  );
  mainWindow = new BrowserWindow({
    width: savedBounds.width,
    height: savedBounds.height,
    ...(typeof savedBounds.x === "number" && typeof savedBounds.y === "number"
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    minWidth: 940,
    minHeight: 640,
    show: false,
    frame: false,
    icon: appLogoPath,
    backgroundColor: "#0a0a0a",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  let windowBoundsSaveTimer = null;
  const persistCurrentWindowBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const maximized = mainWindow.isMaximized();
    const rect = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    desktopStateStore.setWindowBounds({
      width: rect.width,
      height: rect.height,
      x: rect.x,
      y: rect.y,
      maximized,
    });
  };
  const scheduleWindowBoundsSave = () => {
    if (windowBoundsSaveTimer) clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = setTimeout(() => {
      windowBoundsSaveTimer = null;
      persistCurrentWindowBounds();
    }, 250);
  };
  mainWindow.on("resize", scheduleWindowBoundsSave);
  mainWindow.on("move", scheduleWindowBoundsSave);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const appOrigin = new URL(rendererUrl || workspaceGatewayUrl || serverUrl).origin;
    try {
      const parsed = new URL(url);
      if (parsed.origin === appOrigin) {
        return { action: "allow" };
      }
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        if (browserSettingsStore.getSettings().openLinksInEmbeddedBrowser) {
          void embeddedBrowser.openInEmbedded(parsed.toString());
        } else {
          void shell.openExternal(parsed.toString());
        }
      }
    } catch {
      // Ignore invalid URLs.
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const appOrigin = new URL(rendererUrl || workspaceGatewayUrl || serverUrl).origin;
    try {
      const parsed = new URL(url);
      if (parsed.origin !== appOrigin) {
        event.preventDefault();
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
          if (browserSettingsStore.getSettings().openLinksInEmbeddedBrowser) {
            void embeddedBrowser.openInEmbedded(parsed.toString());
          } else {
            void shell.openExternal(parsed.toString());
          }
        }
      }
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.once("ready-to-show", () => {
    if (savedBounds.maximized) mainWindow.maximize();
    if (process.env.VIBEHARNESS_STARTUP_SMOKE !== "1") mainWindow.show();
  });
  mainWindow.on("maximize", () => {
    persistCurrentWindowBounds();
    mainWindow.webContents.send("vibeharness:window-state", true);
  });
  mainWindow.on("unmaximize", () => {
    persistCurrentWindowBounds();
    mainWindow.webContents.send("vibeharness:window-state", false);
  });
  mainWindow.on("close", () => {
    if (windowBoundsSaveTimer) {
      clearTimeout(windowBoundsSaveTimer);
      windowBoundsSaveTimer = null;
    }
    flushRendererState();
    persistCurrentWindowBounds();
  });
  mainWindow.on("closed", () => { mainWindow = undefined; });
  await mainWindow.loadURL(rendererUrl || workspaceGatewayUrl || serverUrl);
}

app.whenReady().then(async () => {
  app.setName("VibeHarness");
  if (typeof app.setAppUserModelId === "function") {
    app.setAppUserModelId("com.vibeharness.desktop");
  }
  await prepareWritableDataDirectories();
  terminalSessions = createTerminalSessions({
    getLocale: currentHostLocale,
    emit: (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(`vibeharness:terminal-${event}`, payload);
    },
  });
  exposeWindowControls();
  try {
    protocol.handle("vibe-media", (request) => {
      try {
        const url = new URL(request.url);
        if (url.hostname === "notification-sound") {
          return notificationSoundResponse({ directory: notificationSoundDirectory(), request });
        }
      } catch {
        // Fallback to wallpaperResponse for 404 handling.
      }
      return wallpaperResponse({ directory: wallpaperDirectory(), request });
    });
    try {
      await ensureCredentialsKey({
        safeStorage,
        keyPath: path.join(app.getPath("userData"), "credential-key.enc"),
        platform: process.platform,
      });
    } catch (error) {
      console.warn("Credential key setup is unavailable; OpenAI sign-in may require host configuration.", error);
    }
    await Promise.all([
      browserHost.start(),
      startWorkspaceGateway(),
      resolveStartupWorkspaceTarget(),
    ]);
    const isDevMode = process.env.VIBEHARNESS_DEV_MODE === "1";
    const agentServerBoot = getOrCreateWorkspaceServer(workspaceRoot)
      .then((server) => {
        serverUrl = server.url;
        return server;
      });
    agentServerBoot.catch((error) => {
      console.error("Initial Agent server failed to start:", error);
    });
    if (isDevMode) {
      await createRendererServer();
    } else {
      await agentServerBoot;
    }
    await createWindow();
    if (process.env.VIBEHARNESS_STARTUP_SMOKE === "1") {
      const readyPath = process.env.VIBEHARNESS_STARTUP_SMOKE_READY_FILE;
      if (!readyPath) throw new Error("VIBEHARNESS_STARTUP_SMOKE_READY_FILE is required for startup verification.");
      await writeFile(readyPath, "ready\n", "utf8");
      app.quit();
      return;
    }
    prewarmRegisteredWorkspacesInBackground();
  } catch (error) {
    browserHost.stop();
    const message = error instanceof Error ? error.message : String(error);
    if (process.env.VIBEHARNESS_STARTUP_SMOKE === "1") {
      console.error(`VibeHarness packaged startup failed: ${message}`, error);
      process.exitCode = 1;
    } else {
      dialog.showErrorBox("VibeHarness failed to start", message);
    }
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverUrl) void createWindow();
});

app.on("before-quit", () => {
  flushRendererState();
  desktopNotifications.dispose();
  embeddedBrowser.dispose();
  terminalSessions?.close();
  for (const server of workspaceServers.values()) {
    if (server.child.exitCode === null) server.child.kill();
  }
  if (rendererServer && rendererServer.exitCode === null) rendererServer.kill();
  if (workspaceGateway) {
    workspaceGateway.close();
    workspaceGateway.closeAllConnections?.();
  }
  browserHost.stop();
  computerHost.stop();
});

app.on("window-all-closed", () => app.quit());
