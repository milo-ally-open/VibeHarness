const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");

let agentServer;
let mainWindow;
let serverUrl;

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

async function startAgentServer() {
  const root = process.env.VIBEHARNESS_PROJECT_ROOT || app.getAppPath();
  const bun = process.env.VIBEHARNESS_BUN_EXECUTABLE || "bun";
  const entry = path.join(root, "src", "server", "server.ts");
  const port = await availablePort();

  agentServer = spawn(bun, [entry], {
    cwd: root,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  agentServer.stdout.on("data", (chunk) => process.stdout.write(chunk));
  agentServer.stderr.on("data", (chunk) => process.stderr.write(chunk));
  agentServer.once("error", (error) => {
    console.error(`Agent server failed to start: ${error.message}`);
  });

  serverUrl = `http://127.0.0.1:${port}`;
  await waitForServer(serverUrl, agentServer);
}

function exposeWindowControls() {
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
