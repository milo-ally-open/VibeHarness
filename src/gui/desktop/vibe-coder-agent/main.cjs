const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { writeFile } = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");

let agentServer;
let mainWindow;
let serverUrl;
let workspaceRoot;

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
  const entry = path.join(root, "src", "server", "vibe-coder-agent", "server.ts");
  const port = await availablePort();

  const child = spawn(bun, [entry], {
    cwd: workspace,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      VIBEHARNESS_PROJECT_ROOT: root,
      VIBEHARNESS_WORKSPACE_ROOT: workspace,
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
  const server = await createAgentServer(workspaceRoot);
  agentServer = server.child;
  serverUrl = server.url;
}

async function selectWorkspace() {
  if (!mainWindow) return { cancelled: true, workspace: workspaceRoot };
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: "选择工作区",
    properties: ["openDirectory", "createDirectory"],
  });
  if (selection.canceled || !selection.filePaths[0]) {
    return { cancelled: true, workspace: workspaceRoot };
  }

  const nextWorkspace = path.resolve(selection.filePaths[0]);
  if (nextWorkspace === workspaceRoot) {
    return { cancelled: false, workspace: workspaceRoot };
  }

  const previousServer = {
    child: agentServer,
    url: serverUrl,
    workspace: workspaceRoot,
  };
  const nextServer = await createAgentServer(nextWorkspace);
  try {
    agentServer = nextServer.child;
    serverUrl = nextServer.url;
    workspaceRoot = nextWorkspace;
    const retirePreviousServer = (_event, navigatedUrl) => {
      if (navigatedUrl !== `${nextServer.url}/`) return;
      mainWindow.webContents.removeListener("did-navigate", retirePreviousServer);
      void stopAgentServer(previousServer.child);
    };
    mainWindow.webContents.on("did-navigate", retirePreviousServer);
    return {
      cancelled: false,
      workspace: workspaceRoot,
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

function exposeWindowControls() {
  ipcMain.handle("vibeharness:select-workspace", selectWorkspace);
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
  await mainWindow.loadURL(serverUrl);
}

app.whenReady().then(async () => {
  app.setName("VibeHarness");
  exposeWindowControls();
  try {
    await startAgentServer();
    await createWindow();
  } catch (error) {
    dialog.showErrorBox("VibeHarness failed to start", error instanceof Error ? error.message : String(error));
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverUrl) void createWindow();
});

app.on("before-quit", () => {
  if (agentServer && agentServer.exitCode === null) agentServer.kill();
});

app.on("window-all-closed", () => app.quit());
