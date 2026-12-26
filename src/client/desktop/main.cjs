const { app, BrowserWindow, dialog, ipcMain, Notification, protocol, safeStorage, screen, shell } = require("electron");
const { spawn } = require("node:child_process");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { homedir, tmpdir } = require("node:os");
const { existsSync } = require("node:fs");
const { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { createBrowserHostController } = require("./Browser/browserHost.cjs");
const { createComputerHostController } = require("./Computer/computerHost.cjs");
const { createEmbeddedBrowserController } = require("./Browser/embeddedBrowser.cjs");
const { createBrowserSettingsStore } = require("./Browser/browserSettingsStore.cjs");
const {
  createTrustedAgentEnvironment,
  ensureCredentialsKey,
} = require("./Credentials/credentialKey.cjs");
const { isMcpCredentialName } = require("./Credentials/mcpCredentials.cjs");
const { readMcpCredentials, updateMcpCredentials } = require("./Credentials/mcpCredentials.cjs");
const { startWithCachedBundleRecovery } = require("./Workspace/agentServerStartup.cjs");
const {
  WALLPAPER_EXTENSIONS,
  importWallpapers,
  readWallpaperSettings,
  registerWallpaperProtocol,
  removeWallpaper,
  writeWallpaperSettings,
} = require("./Background/wallpaper.cjs");
const { createTerminalSessions } = require("./Inspector/terminalSessions.cjs");
const { copyDirectoryWithoutOverwriting, migrateLegacyDataOnce } = require("./Workspace/dataMigration.cjs");
const {
  clampWindowBounds,
  createDesktopStateStore,
  resolveStartupWorkspace,
} = require("./Workspace/desktopStateStore.cjs");
const { resolveVibeHarnessHome } = require("./Workspace/vibeharnessHome.cjs");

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
let vibeHarnessHomeLayout;
let userDataFallbackActive = false;
let registeredWorkspaces = [];
let workspaceActivationSequence = 0;
const agentHostToken = randomBytes(32).toString("base64url");
// Keep one Agent server per workspace so switching does not cold-start the whole runtime
// or terminate tool calls that are still running in the previous workspace.
const workspaceServers = new Map();
const startingWorkspaceServers = new Map();
const desktopStateStore = createDesktopStateStore({
  getFilePath: () => path.join(app.getPath("userData"), "desktop-state.json"),
});
const browserSettingsStore = createBrowserSettingsStore({
  getFilePath: () => path.join(app.getPath("userData"), "browser-settings.json"),
});
const embeddedBrowser = createEmbeddedBrowserController({
  getWindow: () => mainWindow,
  openExternal: (targetUrl) => shell.openExternal(targetUrl),
  getSettings: () => browserSettingsStore.getSettings(),
  getInitialUrl: () => desktopStateStore.getState().embeddedBrowserUrl,
  onUrlChange: (url) => desktopStateStore.setEmbeddedBrowserUrl(url),
});
const computerHost = createComputerHostController({
  getTempDir: () => path.join(
    vibeHarnessHomeLayout?.tempDir || path.join(app.getPath("userData"), "tmp"),
    "computer-use",
  ),
  getBunExecutable: resolveAgentBunExecutable,
  onInterrupt: () => {
    void abortActiveWorkspaceRuns("Computer Use interrupted by user (Esc).");
  },
});

async function abortActiveWorkspaceRuns(reason) {
  const targets = new Map(workspaceServers);
  if (serverUrl && !Array.from(targets.values()).some((server) => server.url === serverUrl)) {
    targets.set("__active__", { url: serverUrl });
  }
  await Promise.all([...targets.values()].map(async (server) => {
    try {
      await fetch(`${server.url}/api/runs/abort`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentHostToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ reason }),
      });
    } catch {
      // Best-effort abort across active workspace servers.
    }
  }));
}
const browserHost = createBrowserHostController({
  scratchRoot: path.join(tmpdir(), "vibeharness-previews", randomUUID()),
  getWorkspaceRoot: () => workspaceRoot,
  getAgentGuest: () => embeddedBrowser.getAgentWebContents(),
  onAgentBrowserActivity: () => embeddedBrowser.revealForAgent(),
  onComputerCommand: (command) => computerHost.handleCommand(command),
  getOAuthBrowserLaunchConfig: () => {
    if (!userDataFallbackActive) return undefined;
    const profileDirectory = path.join(app.getPath("userData"), "oauth-browser-profile-v5");
    const temporaryDirectory = path.join(profileDirectory, "Temp");
    return { profileDirectory, temporaryDirectory };
  },
});

async function probeWritableDirectory(directory) {
  await mkdir(directory, { recursive: true });
  const probe = path.join(directory, `.vibeharness-write-${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(probe, "ok", { flag: "wx" });
  } finally {
    await unlink(probe).catch(() => undefined);
  }
}

async function prepareWritableDataDirectories() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const installRoot = app.isPackaged ? path.dirname(process.execPath) : root;
  const previousUserData = app.getPath("userData");
  vibeHarnessHomeLayout = await resolveVibeHarnessHome({
    env: process.env,
    homeDir: homedir(),
    installRoot,
    probeWritable: probeWritableDirectory,
  });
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
  if (migration.reason === "destination-already-populated") {
    console.info("Keeping existing VIBEHARNESS_HOME data; legacy migration will not re-add removed sessions.");
  } else {
    await copyDirectoryWithoutOverwriting(legacyCacheData, vibeHarnessHomeLayout.vibeHarnessDataDir);
  }

  app.setPath("userData", vibeHarnessHomeLayout.userDataDir);
  userDataFallbackActive = vibeHarnessHomeLayout.source !== "install-dir" && vibeHarnessHomeLayout.source !== "env";
  await copyDirectoryWithoutOverwriting(
    path.join(root, ".vibeharness-cache", "desktop-data"),
    vibeHarnessHomeLayout.userDataDir,
  );
  await copyDirectoryWithoutOverwriting(previousUserData, vibeHarnessHomeLayout.userDataDir);
  await copyDirectoryWithoutOverwriting(
    path.join(app.getPath("appData"), "Electron"),
    vibeHarnessHomeLayout.userDataDir,
  );
  console.info(`Using VIBEHARNESS_HOME (${vibeHarnessHomeLayout.source}): '${vibeHarnessHomeLayout.home}'.`);
}

function workspaceKey(value) {
  const normalized = path.normalize(path.resolve(value));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function wallpaperDirectory() {
  return path.join(app.getPath("userData"), "VibeHarness", "wallpapers");
}

function wallpaperSettingsPath() {
  return path.join(wallpaperDirectory(), "settings.json");
}

async function loadWorkspaceRegistry() {
  workspaceRegistryPath = path.join(app.getPath("userData"), "workspaces.json");
  workspaceNamesPath = path.join(app.getPath("userData"), "workspace-names.json");
  try {
    const stored = JSON.parse(await readFile(workspaceRegistryPath, "utf8"));
    if (!Array.isArray(stored)) throw new TypeError("Workspace registry must contain an array.");
    // Old or manually edited registries can contain empty entries. They render
    // as phantom workspaces and later reach listWorkspaceSessions(""), which
    // fails in an IPC handler when the sidebar eagerly loads each workspace.
    registeredWorkspaces = [...new Set(stored
      .filter((value) => typeof value === "string" && value.trim().length > 0)
      .map((value) => path.resolve(value)))];
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    registeredWorkspaces = [];
  }
}

async function registerWorkspace(workspace) {
  const resolvedWorkspace = path.resolve(workspace);
  if (registeredWorkspaces.some((item) => workspaceKey(item) === workspaceKey(resolvedWorkspace))) return;
  const next = [...registeredWorkspaces, resolvedWorkspace];
  await mkdir(path.dirname(workspaceRegistryPath), { recursive: true });
  const temporaryPath = `${workspaceRegistryPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(next, null, 2), "utf8");
  await rename(temporaryPath, workspaceRegistryPath);
  registeredWorkspaces = next;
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
    await new Promise((resolve) => setTimeout(resolve, 150));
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

async function createAgentServer(workspace) {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const bun = resolveAgentBunExecutable();
  const entry = path.join(root, "src", "server", "server.ts");
  const port = await availablePort();
  const mcpCredentials = await readMcpCredentials(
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
    VIBEHARNESS_WORKSPACE_ROOT: workspace,
    VIBEHARNESS_RUNTIME_TEMP_DIR: vibeHarnessHomeLayout?.tempDir || path.join(app.getPath("userData"), "runtime-tmp"),
    ...(vibeHarnessHomeLayout?.tempDir ? { TEMP: vibeHarnessHomeLayout.tempDir, TMP: vibeHarnessHomeLayout.tempDir } : {}),
    VIBEHARNESS_BROWSER_HOST: browserHost.baseUrl,
    VIBEHARNESS_BROWSER_HOST_TOKEN: browserHost.token,
  });
  // The trusted backend needs this host-provisioned key to decrypt provider
  // credentials. External MCP/LSP child processes filter it before spawning.

  const child = spawn(bun, [entry], {
    cwd: workspace,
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
    console.info(`\u001b[32m✓ Agent service ready\u001b[0m ${workspace}: ${url}`);
    const server = { child, url, workspace };
    child.once("exit", (code, signal) => {
      if (workspaceServers.get(workspaceKey(workspace)) === server) {
        workspaceServers.delete(workspaceKey(workspace));
      }
      console.error(
        `Agent server for '${workspace}' exited (code ${code ?? "unknown"}${signal ? `, signal ${signal}` : ""}).`
        + (recentOutput() ? `\nRecent server output:\n${recentOutput()}` : ""),
      );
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
    let targetServerUrl = serverUrl;
    if (requestedWorkspace) {
      if (!registeredWorkspaces.some(
        (registered) => workspaceKey(registered) === workspaceKey(requestedWorkspace),
      )) {
        response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "The requested workspace is not registered." }));
        return;
      }
      try {
        const routedServer = await getOrCreateWorkspaceServer(requestedWorkspace);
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

    if (queryWorkspace !== null) requestUrl.searchParams.delete("workspace");
    if (request.method === "POST" && /^\/api\/sessions\/[^/]+\/run$/.test(requestUrl.pathname)) {
      computerHost.clearInterrupt();
    }
    const target = new URL(`${requestUrl.pathname}${requestUrl.search}`, targetServerUrl);
    const headers = { ...request.headers, host: target.host };
    delete headers["x-vibeharness-workspace"];

    const upstream = http.request(target, {
      method: request.method,
      headers,
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.once("error", (error) => {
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
      if (isExpectedGatewayAbort(error, request, response)) return;
      console.error(`Workspace gateway could not reach ${target.origin}: ${error.message}`);
      if (!response.headersSent) {
        response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "The active Agent server is unavailable." }));
      } else {
        response.destroy();
      }
    });
    request.once("aborted", () => upstream.destroy());
    response.once("close", () => {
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

async function startAgentServer() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  await loadWorkspaceRegistry();
  const savedDesktopState = desktopStateStore.getState();
  workspaceRoot = resolveStartupWorkspace({
    explicitWorkspace: process.env.VIBEHARNESS_WORKSPACE_ROOT,
    projectRoot: root,
    savedWorkspace: savedDesktopState.activeWorkspace,
    registeredWorkspaces,
  });
  await registerWorkspace(workspaceRoot);
  if (!process.env.VIBEHARNESS_WORKSPACE_ROOT) {
    desktopStateStore.setActiveWorkspace(workspaceRoot);
  }
  const server = await getOrCreateWorkspaceServer(workspaceRoot);
  serverUrl = server.url;
}

async function getOrCreateWorkspaceServer(workspace) {
  const key = workspaceKey(workspace);
  const existing = workspaceServers.get(key);
  if (existing && existing.child.exitCode === null) return existing;

  const inFlight = startingWorkspaceServers.get(key);
  if (inFlight) return inFlight;

  const starting = startWithCachedBundleRecovery(createAgentServer, workspace).then((server) => {
    workspaceServers.set(key, server);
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
  if (existing && existing.child.exitCode === null) return false;
  if (existing) workspaceServers.delete(key);
  if (startingWorkspaceServers.has(key)) return false;
  // Keep directory-picker interactions responsive; activation will await this same promise.
  void getOrCreateWorkspaceServer(workspace).catch((error) => {
    console.warn(`Could not prewarm Agent server for '${workspace}':`, error);
  });
  return true;
}

const STARTUP_PREWARM_LIMIT = 6;
const STARTUP_PREWARM_CONCURRENCY = 2;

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

async function changeWorkspace(nextWorkspace) {
  const activationSequence = ++workspaceActivationSequence;
  const resolvedWorkspace = path.resolve(nextWorkspace);
  const workspaceInfo = await stat(resolvedWorkspace);
  if (!workspaceInfo.isDirectory()) {
    throw new Error("所选工作区必须是一个目录。");
  }
  const sameWorkspace = process.platform === "win32"
    ? resolvedWorkspace.toLowerCase() === workspaceRoot.toLowerCase()
    : resolvedWorkspace === workspaceRoot;
  if (sameWorkspace) {
    await registerWorkspace(resolvedWorkspace);
    desktopStateStore.setActiveWorkspace(resolvedWorkspace);
    if (activationSequence !== workspaceActivationSequence) {
      return { cancelled: true, workspace: workspaceRoot, workspaces: registeredWorkspaces };
    }
    const startingServer = getOrCreateWorkspaceServer(resolvedWorkspace);
    void startingServer.then((server) => {
      if (activationSequence === workspaceActivationSequence
        && workspaceKey(workspaceRoot) === workspaceKey(resolvedWorkspace)) {
        serverUrl = server.url;
      }
    }).catch((error) => {
      console.error(`Could not restart Agent server for '${resolvedWorkspace}':`, error);
    });
    return {
      cancelled: false,
      workspace: workspaceRoot,
      workspaces: registeredWorkspaces,
    };
  }

  await registerWorkspace(resolvedWorkspace);
  if (activationSequence !== workspaceActivationSequence) {
    return { cancelled: true, workspace: workspaceRoot, workspaces: registeredWorkspaces };
  }

  // Switch the visible workspace before the cold Agent server finishes booting.
  // The gateway starts or joins that server on the first workspace API request.
  workspaceRoot = resolvedWorkspace;
  desktopStateStore.setActiveWorkspace(resolvedWorkspace);
  const startingServer = getOrCreateWorkspaceServer(resolvedWorkspace);
  void startingServer.then((nextServer) => {
    if (activationSequence === workspaceActivationSequence
      && workspaceKey(workspaceRoot) === workspaceKey(resolvedWorkspace)) {
      serverUrl = nextServer.url;
    }
  }).catch((error) => {
    console.error(`Could not start Agent server for '${resolvedWorkspace}':`, error);
  });
  return {
    cancelled: false,
    workspace: workspaceRoot,
    workspaces: registeredWorkspaces,
    starting: true,
  };
}

async function selectWorkspace(event) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can select a workspace.");
  }
  if (!mainWindow) return { cancelled: true, workspace: workspaceRoot };
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: "打开或新建工作区",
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
  if (!mainWindow) return { cancelled: true, workspaces: registeredWorkspaces };
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: "添加工作区",
    properties: ["openDirectory", "createDirectory"],
  });
  if (selection.canceled || !selection.filePaths[0]) {
    return { cancelled: true, workspaces: registeredWorkspaces };
  }
  const selectedWorkspace = path.resolve(selection.filePaths[0]);
  const workspaceInfo = await stat(selectedWorkspace);
  if (!workspaceInfo.isDirectory()) {
    throw new Error("所选工作区必须是一个目录。");
  }
  await registerWorkspace(selectedWorkspace);
  prewarmWorkspaceServer(selectedWorkspace);
  return {
    cancelled: false,
    workspace: selectedWorkspace,
    workspaces: registeredWorkspaces,
  };
}

async function removeWorkspace(event, workspacePath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can remove a workspace.");
  }
  if (typeof workspacePath !== "string" || !workspacePath.trim()) {
    throw new TypeError("Workspace path must be a non-empty string.");
  }
  const resolvedWorkspace = path.resolve(workspacePath);
  const index = registeredWorkspaces.findIndex(
    (registered) => workspaceKey(registered) === workspaceKey(resolvedWorkspace),
  );
  if (index < 0) throw new Error("Only a registered workspace can be removed.");
  if (workspaceKey(resolvedWorkspace) === workspaceKey(workspaceRoot)) {
    throw new Error("Switch to another workspace before removing this one from the list.");
  }

  const previous = registeredWorkspaces;
  const next = registeredWorkspaces.filter((_, itemIndex) => itemIndex !== index);
  const names = await readWorkspaceNames();
  for (const key of Object.keys(names)) {
    if (workspaceKey(key) === workspaceKey(resolvedWorkspace)) delete names[key];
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
    registeredWorkspaces = next;
    await rename(namesTemporaryPath, workspaceNamesPath);
  } catch (error) {
    if (registryCommitted) {
      const rollbackPath = `${workspaceRegistryPath}.${process.pid}.${randomUUID()}.rollback`;
      try {
        await writeFile(rollbackPath, JSON.stringify(previous, null, 2), "utf8");
        await rename(rollbackPath, workspaceRegistryPath);
        registeredWorkspaces = previous;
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
  return { removed: true, workspaces: registeredWorkspaces, workspaceNames: names };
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

async function listWorkspaceSessions(event, workspacePath) {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Only the VibeHarness window can list workspace sessions.");
  }
  if (typeof workspacePath !== "string" || !workspacePath.trim()) {
    // Renderer startup and stale workspaces can race the first registry read.
    // An empty path has no sessions; treating it as an empty result is safer
    // than surfacing an IPC exception from a background sidebar refresh.
    return [];
  }
  const resolvedWorkspace = path.resolve(workspacePath);
  if (!registeredWorkspaces.some(
    (registered) => workspaceKey(registered) === workspaceKey(resolvedWorkspace),
  )) {
    throw new Error("Only a registered workspace can be opened.");
  }
  const dataRoot = applicationDataRoot
    ?? process.env.XDG_DATA_HOME
    ?? process.env.LOCALAPPDATA
    ?? path.join(homedir(), ".local", "share");
  const applicationRoot = path.resolve(process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath());
  let sessionsDirectory = path.join(dataRoot, "VibeHarness", "sessions");
  if (workspaceKey(applicationRoot) !== workspaceKey(resolvedWorkspace)) {
    const identity = process.platform === "win32"
      ? resolvedWorkspace.toLocaleLowerCase()
      : resolvedWorkspace;
    const key = createHash("sha256").update(identity).digest("hex").slice(0, 24);
    sessionsDirectory = path.join(dataRoot, "VibeHarness", "workspaces", key, "sessions");
  }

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
    const cwd = typeof options.cwd === "string" ? path.resolve(options.cwd) : workspaceRoot;
    const allowed = registeredWorkspaces.some((root) => {
      const relative = path.relative(path.resolve(root), cwd);
      return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    });
    if (!allowed) throw new Error("终端只能在已添加的工作区目录中启动。");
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
    const workspacePath = path.resolve(payload.workspacePath);
    if (!registeredWorkspaces.some((registered) =>
      workspaceKey(registered) === workspaceKey(workspacePath))) {
      return false;
    }
    if (!Notification.isSupported()) return false;

    const bodyByStatus = {
      completed: "Agent 已完成本轮回复。",
      failed: "Agent 运行失败。",
      budget_exhausted: "Agent 运行失败。",
      aborted: "本轮已停止。",
    };
    const notification = new Notification({
      title: "VibeHarness",
      body: bodyByStatus[payload.status],
      silent: false,
    });
    notification.on("click", () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send("vibeharness:focus-session", {
        sessionId: payload.sessionId,
        workspacePath,
      });
    });
    notification.show();
    return true;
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
      ...(reloaded ? {} : { warning: "凭据已加密保存，但部分 Agent 服务未能即时重连；请重新加载 MCP 或重启应用。" }),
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
      title: kind === "folder" ? "添加文件夹" : "上传附件",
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
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: kind === "image" ? "选择背景图片" : "选择背景视频",
      properties: ["openFile", "multiSelections"],
      filters: [{
        name: kind === "image" ? "图片" : "视频",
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
  ipcMain.handle("vibeharness:select-extension-source", async (event, kind) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can import an extension.");
    }
    if (kind !== "file" && kind !== "directory") {
      throw new TypeError("Extension source selection must be a file or directory.");
    }
    const selection = await dialog.showOpenDialog(mainWindow, kind === "directory"
      ? {
        title: "选择插件目录",
        properties: ["openDirectory"],
      }
      : {
        title: "选择插件入口文件",
        properties: ["openFile"],
        filters: [{ name: "Plugin source", extensions: ["ts", "mts", "js", "mjs", "cjs"] }],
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
    const selection = await dialog.showOpenDialog(mainWindow, kind === "directory"
      ? {
        title: "选择 Skill 目录",
        properties: ["openDirectory"],
      }
      : {
        title: "选择 SKILL.md",
        properties: ["openFile"],
        filters: [{ name: "Skill instructions", extensions: ["md"] }],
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
  ipcMain.handle("vibeharness:get-workspace-names", async (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can read workspace names.");
    }
    return readWorkspaceNames();
  });
  ipcMain.handle("vibeharness:set-workspace-name", async (event, workspace, name) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can update workspace names.");
    }
    if (typeof workspace !== "string" || typeof name !== "string") {
      throw new TypeError("Workspace and display name must be strings.");
    }
    const resolvedWorkspace = path.resolve(workspace);
    if (!registeredWorkspaces.some(
      (registered) => workspaceKey(registered) === workspaceKey(resolvedWorkspace),
    )) {
      throw new Error("Only a registered workspace can be renamed.");
    }
    const displayName = name.trim();
    if (!displayName || displayName.length > 100) {
      throw new Error("Workspace display name must contain 1 to 100 characters.");
    }
    const names = await readWorkspaceNames();
    names[resolvedWorkspace] = displayName;
    await mkdir(path.dirname(workspaceNamesPath), { recursive: true });
    const temporaryPath = `${workspaceNamesPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(names, null, 2), "utf8");
    await rename(temporaryPath, workspaceNamesPath);
    return names;
  });
  ipcMain.handle("vibeharness:reveal-workspace", async (event, requestedWorkspace) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can open the workspace directory.");
    }
    const targetWorkspace = requestedWorkspace ?? workspaceRoot;
    if (typeof targetWorkspace !== "string" || !targetWorkspace) {
      throw new Error("No workspace is active.");
    }
    const resolvedWorkspace = path.resolve(targetWorkspace);
    if (!registeredWorkspaces.some(
      (registered) => workspaceKey(registered) === workspaceKey(resolvedWorkspace),
    )) {
      throw new Error("Only a registered workspace can be opened.");
    }
    return shell.openPath(resolvedWorkspace);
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
      title: "导出对话",
      defaultPath: filename,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (selection.canceled || !selection.filePath) return { cancelled: true };

    await writeFile(selection.filePath, input.content, "utf8");
    return { cancelled: false, filePath: selection.filePath };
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
    mainWindow.show();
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
    persistCurrentWindowBounds();
  });
  mainWindow.on("closed", () => { mainWindow = undefined; });
  await mainWindow.loadURL(rendererUrl || workspaceGatewayUrl || serverUrl);
}

app.whenReady().then(async () => {
  app.setName("VibeHarness");
  await prepareWritableDataDirectories();
  terminalSessions = createTerminalSessions({
    emit: (event, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(`vibeharness:terminal-${event}`, payload);
    },
  });
  exposeWindowControls();
  try {
    registerWallpaperProtocol({ protocol, directory: wallpaperDirectory() });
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
    ]);
    await Promise.all([
      startAgentServer(),
      process.env.VIBEHARNESS_DEV_MODE === "1" ? createRendererServer() : Promise.resolve(),
    ]);
    await createWindow();
    prewarmRegisteredWorkspacesInBackground();
  } catch (error) {
    browserHost.stop();
    dialog.showErrorBox("VibeHarness failed to start", error instanceof Error ? error.message : String(error));
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverUrl) void createWindow();
});

app.on("before-quit", () => {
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
