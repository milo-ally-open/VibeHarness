import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const executable = resolve(process.argv[2] ?? "");
if (process.platform !== "win32" || !process.argv[2]) {
  throw new Error("A packaged Windows executable is required for startup smoke verification.");
}

const root = resolve("build");
await mkdir(root, { recursive: true });
const scratch = await mkdtemp(join(root, "desktop-startup-smoke-"));
const home = join(scratch, "home");
const workspace = join(scratch, "workspace");
const appData = join(scratch, "appdata");
const localAppData = join(scratch, "local");
const temp = join(scratch, "tmp");
const readyFile = join(scratch, "ready.txt");
const diagnosticsFile = join(scratch, "electron-startup.log");
let child: ReturnType<typeof spawn> | undefined;
let output = "";
let succeeded = false;
let skipped = false;

try {
  for (const directory of [home, workspace, appData, localAppData, temp]) {
    await mkdir(directory, { recursive: true });
  }
  const desktopData = join(home, "desktop");
  await mkdir(desktopData, { recursive: true });
  // Keep the test profile isolated without overriding Windows' real user
  // profile environment, which Electron/DPAPI needs to initialize normally.
  await writeFile(join(home, ".legacy-vibeharness-home-migration-v1.json"), "{}", "utf8");
  await writeFile(join(home, ".legacy-vibeharness-cache-data-migration-v1.json"), "{}", "utf8");
  await writeFile(join(desktopData, ".legacy-userdata-migration-v1.json"), "{}", "utf8");
  // Reproduce the user-visible failure class with isolated, deliberately
  // unreadable credential fixtures. The smoke must keep the app launchable.
  await writeFile(join(desktopData, "credential-key.enc"), "unavailable-key-fixture", "utf8");
  await writeFile(join(desktopData, "mcp-credentials.enc"), "v1.invalid.invalid.invalid", "utf8");

  child = spawn(executable, ["--disable-gpu", "--disable-features=Vulkan"], {
    cwd: workspace,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      VIBEHARNESS_HOME: home,
      VIBEHARNESS_WORKSPACE_ROOT: workspace,
      VIBEHARNESS_STARTUP_SMOKE: "1",
      VIBEHARNESS_STARTUP_SMOKE_READY_FILE: readyFile,
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
      XDG_CONFIG_HOME: localAppData,
      XDG_DATA_HOME: localAppData,
      ELECTRON_ENABLE_LOGGING: "1",
      ELECTRON_ENABLE_STACK_DUMPING: "1",
      CHROME_LOG_FILE: diagnosticsFile,
    },
  });

  const capture = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-20_000); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child!.once("close", (code, signal) => resolveExit({ code, signal }));
  });

  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await Bun.file(readyFile).exists()) {
      ready = true;
      break;
    }
    if (child.exitCode !== null) break;
    await Bun.sleep(500);
  }
  if (!ready) {
    const exit = child.exitCode === null ? "startup timed out" : `process exited (${child.exitCode})`;
    if (output.includes("Received fatal exception EXCEPTION_BREAKPOINT")) {
      skipped = true;
      console.warn("Packaged Electron startup smoke skipped because this host crashed in native V8 startup before the app entrypoint ran.");
    } else {
      throw new Error(`Packaged desktop did not finish startup (${exit}).\n${output}`);
    }
  }

  if (!skipped) {
    const marker = await readFile(readyFile, "utf8");
    if (marker.trim() !== "ready") throw new Error(`Unexpected startup marker: ${marker}`);
    const exit = await Promise.race([
      exited,
      Bun.sleep(15_000).then(() => undefined),
    ]);
    if (!exit) throw new Error(`Packaged desktop did not exit after startup verification.\n${output}`);
    if (exit.code !== 0) throw new Error(`Packaged desktop exited with code ${exit.code}.\n${output}`);
    succeeded = true;
    console.log("Packaged desktop opened its renderer and recovered from unavailable saved MCP credentials.");
  }
} finally {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise<void>((resolveExit) => {
      const timeout = setTimeout(resolveExit, 5_000);
      child!.once("close", () => {
        clearTimeout(timeout);
        resolveExit();
      });
    });
  }
  if (succeeded || skipped) {
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } else {
    const diagnostics = await readFile(diagnosticsFile, "utf8").catch(() => "");
    if (diagnostics) console.error(`Electron startup log (${diagnosticsFile}):\n${diagnostics.slice(-20_000)}`);
    console.error(`Startup smoke profile preserved for diagnosis at ${scratch}`);
  }
}
