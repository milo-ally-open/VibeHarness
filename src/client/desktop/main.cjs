const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require("electron");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { mkdir, readFile, rename, stat, writeFile } = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { createBrowserHostController } = require("./Browser/browserHost.cjs");
const { ensureCredentialsKey } = require("./Credentials/credentialKey.cjs");

let agentServer;
let rendererServer;
let mainWindow;
let serverUrl;
let rendererUrl;
let workspaceRoot;
let workspaceRegistryPath;
let registeredWorkspaces = [];
const browserHost = createBrowserHostController({
  getWorkspaceRoot: () => workspaceRoot,
});

function workspaceKey(value) {
  const normalized = path.normalize(path.resolve(value));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function loadWorkspaceRegistry() {
  workspaceRegistryPath = path.join(app.getPath("userData"), "workspaces.json");
  try {
    const stored = JSON.parse(await readFile(workspaceRegistryPath, "utf8"));
    if (!Array.isArray(stored)) throw new TypeError("Workspace registry must contain an array.");
    registeredWorkspaces = stored.filter((value) => typeof value === "string");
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

async function createAgentServer(workspace) {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const bun = process.env.VIBEHARNESS_BUN_EXECUTABLE || "bun";
  const entry = path.join(root, "src", "server", "server.ts");
  const port = await availablePort();

  const child = spawn(bun, [entry], {
    cwd: workspace,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      VIBEHARNESS_PROJECT_ROOT: root,
      VIBEHARNESS_WORKSPACE_ROOT: workspace,
      VIBEHARNESS_BROWSER_HOST: browserHost.baseUrl,
      VIBEHARNESS_BROWSER_HOST_TOKEN: browserHost.token,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  child.once("error", (error) => {
    console.error(`Agent server failed to start: ${error.message}`);
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(url, child);
    return { child, url };
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function createRendererServer() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const bun = process.env.VIBEHARNESS_BUN_EXECUTABLE || "bun";
  const vite = path.join(root, "node_modules", "vite", "bin", "vite.js");
  const config = path.join(root, "src", "client", "desktop", "vite.config.ts");
  const port = await availablePort();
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
      ...process.env,
      VIBEHARNESS_BACKEND_URL: serverUrl,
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

async function stopAgentServer(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill();
  });
}

async function startAgentServer() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  workspaceRoot = process.env.VIBEHARNESS_WORKSPACE_ROOT || root;
  await loadWorkspaceRegistry();
  await registerWorkspace(workspaceRoot);
  const server = await createAgentServer(workspaceRoot);
  agentServer = server.child;
  serverUrl = server.url;
}

async function changeWorkspace(nextWorkspace) {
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
    return {
      cancelled: false,
      workspace: workspaceRoot,
      workspaces: registeredWorkspaces,
    };
  }

  const previousServer = {
    child: agentServer,
    url: serverUrl,
    workspace: workspaceRoot,
  };
  const nextServer = await createAgentServer(resolvedWorkspace);
  try {
    await registerWorkspace(resolvedWorkspace);
    agentServer = nextServer.child;
    serverUrl = nextServer.url;
    workspaceRoot = resolvedWorkspace;
    const retirePreviousServer = (_event, navigatedUrl) => {
      if (navigatedUrl !== `${nextServer.url}/`) return;
      mainWindow.webContents.removeListener("did-navigate", retirePreviousServer);
      void stopAgentServer(previousServer.child);
    };
    mainWindow.webContents.on("did-navigate", retirePreviousServer);
    return {
      cancelled: false,
      workspace: workspaceRoot,
      workspaces: registeredWorkspaces,
      serverUrl: nextServer.url,
    };
  } catch (error) {
    agentServer = previousServer.child;
    serverUrl = previousServer.url;
    workspaceRoot = previousServer.workspace;
    await stopAgentServer(nextServer.child);
    throw error;
  }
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
  ipcMain.handle("vibeharness:select-workspace", selectWorkspace);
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
  ipcMain.handle("vibeharness:list-workspaces", (event) => {
    if (event.sender !== mainWindow?.webContents) {
      throw new Error("Only the VibeHarness window can list workspaces.");
    }
    return registeredWorkspaces;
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
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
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

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === new URL(serverUrl).origin) {
      return { action: "allow" };
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== new URL(serverUrl).origin) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("maximize", () => mainWindow.webContents.send("vibeharness:window-state", true));
  mainWindow.on("unmaximize", () => mainWindow.webContents.send("vibeharness:window-state", false));
  mainWindow.on("closed", () => { mainWindow = undefined; });
  await mainWindow.loadURL(rendererUrl || serverUrl);
}

app.whenReady().then(async () => {
  app.setName("VibeHarness");
  exposeWindowControls();
  try {
    try {
      await ensureCredentialsKey({
        safeStorage,
        keyPath: path.join(app.getPath("userData"), "credential-key.enc"),
        platform: process.platform,
      });
    } catch (error) {
      console.warn("Credential key setup is unavailable; OpenAI sign-in may require host configuration.", error);
    }
    await browserHost.start();
    await startAgentServer();
    if (process.env.VIBEHARNESS_DEV_MODE === "1") {
      await createRendererServer();
    }
    await createWindow();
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
  if (agentServer && agentServer.exitCode === null) agentServer.kill();
  if (rendererServer && rendererServer.exitCode === null) rendererServer.kill();
  browserHost.stop();
});

app.on("window-all-closed", () => app.quit());
