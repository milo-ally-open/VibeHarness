import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const output = resolve(process.argv[2] ?? "dist/installers");
const platform = process.argv[3] ?? (process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux");
const arch = process.argv[4] ?? process.arch;
const candidates = platform === "win" ? ["win-unpacked/resources", "win-arm64-unpacked/resources", "resources"]
  : platform === "mac" ? ["mac/VibeHarness.app/Contents/Resources", "mac-arm64/VibeHarness.app/Contents/Resources"]
  : ["linux-unpacked/resources", "linux-arm64-unpacked/resources"];
const resources = candidates.map(path => join(output, path)).find(path => existsSync(join(path, "app")));
if (!resources) throw new Error(`Packaged resources missing under ${output}`);
const app = join(resources, "app");
const gui = join(app, "build", "gui", "index.html");
const bun = join(resources, "bin", platform === "win" ? "bun.exe" : "bun");
for (const path of [gui, bun, join(app, "src", "server", "server.ts"), join(app, "src", "client", "desktop", "main.cjs")]) {
  if (!existsSync(path)) throw new Error(`Missing packaged file: ${path}`);
}
const manifest = JSON.parse(await readFile(join(app, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
for (const dependency of Object.keys(manifest.dependencies ?? {})) {
  if (!existsSync(join(app, "node_modules", dependency, "package.json"))) {
    throw new Error(`Missing packaged dependency: ${dependency}`);
  }
}
const targetOs = platform === "win" ? "win32" : platform === "mac" ? "darwin" : "linux";
if (targetOs !== process.platform || arch !== process.arch) {
  console.log("Packaged files verified. Runtime smoke tests require a matching target host.");
  process.exit(0);
}
// Exercise the native terminal module with the packaged Electron ABI.
const electron = (platform === "mac"
  ? [join(resources, "..", "MacOS", "VibeHarness")]
  : platform === "win" ? [join(dirname(resources), "VibeHarness.exe")]
    : [join(dirname(resources), "vibeharness"), join(dirname(resources), "VibeHarness")]
).find(existsSync);
if (!electron) throw new Error("Packaged Electron executable is missing.");
const terminalCheck = `
const pty = require(process.argv[1]);
const windows = process.platform === "win32";
const terminal = pty.spawn(windows ? (process.env.ComSpec || "cmd.exe") : "/bin/sh",
  windows ? ["/d", "/c", "echo VIBE_PTY_OK"] : ["-c", "printf VIBE_PTY_OK"],
  { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
let output = "";
terminal.onData(data => output += data);
terminal.onExit(({ exitCode }) => process.exit(exitCode === 0 && output.includes("VIBE_PTY_OK") ? 0 : 1));
setTimeout(() => { terminal.kill(); process.exit(2); }, 15000).unref();
`;
const terminal = spawnSync(electron, ["-e", terminalCheck, join(app, "node_modules", "node-pty")], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, encoding: "utf8", timeout: 20000,
});
if (terminal.status !== 0) throw new Error(`Packaged terminal failed: ${terminal.stderr || terminal.error || terminal.status}`);
console.log("Packaged Electron terminal verified.");
// Run the actual packaged backend without access to the checkout or system runtimes.
const scratch = await mkdtemp(join(output, "package-smoke-"));
for (const name of ["workspace", "home", "tmp", "data"]) await mkdir(join(scratch, name));
const env: NodeJS.ProcessEnv = {
  ...process.env, VIBEHARNESS_PROJECT_ROOT: app, VIBEHARNESS_TOOL_RUNTIME_ROOT: join(resources, "tool-runtimes"),
  VIBEHARNESS_BUN_EXECUTABLE: bun, VIBEHARNESS_WORKSPACE_ROOT: join(scratch, "workspace"),
  VIBEHARNESS_HOME: join(scratch, "home"), VIBEHARNESS_CONFIG_DIR: join(scratch, "data"),
  LOCALAPPDATA: join(scratch, "data"), XDG_DATA_HOME: join(scratch, "data"),
  TEMP: join(scratch, "tmp"), TMP: join(scratch, "tmp"), TMPDIR: join(scratch, "tmp"),
  HOST: "127.0.0.1", PORT: "0",
};
for (const key of ["VIBEHARNESS_WORKSPACE_FOLDERS", "VIBEHARNESS_WORKSPACE_ID", "VIBEHARNESS_HOST_TOKEN",
  "VIBEHARNESS_CREDENTIALS_KEY", "VIBEHARNESS_MCP_CREDENTIALS", "NODE_PATH"]) delete env[key];
const child = spawn(bun, ["--no-install", join(app, "src", "server", "server.ts")], { cwd: join(scratch, "workspace"), env, windowsHide: true });
let outputText = "";
let port: number | undefined;
for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => {
  outputText = (outputText + String(chunk)).slice(-16000);
  const match = outputText.match(/VibeHarness server listening at http:\/\/127\.0\.0\.1:(\d+)/);
  if (match) port = Number(match[1]);
});
try {
  for (let i = 0; i < 180 && !port && child.exitCode === null; i++) await Bun.sleep(500);
  if (!port) throw new Error(`Packaged server failed to start:\n${outputText}`);
  const base = `http://127.0.0.1:${port}`;
  const response = await fetch(base + "/");
  const html = await response.text();
  if (!response.ok || !html.includes('id="root"')) throw new Error(`Packaged GUI failed: ${response.status} ${html.slice(0, 200)}`);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]!);
  if (!assets.some(path => path.endsWith(".js"))) throw new Error("Packaged GUI has no JavaScript bundle.");
  for (const asset of assets) if (!(await fetch(base + asset)).ok) throw new Error(`Missing GUI asset ${asset}`);
  console.log(`Packaged backend and GUI verified on port ${port}; ${assets.length} assets served.`);
} finally {
  child.kill();
  await Promise.race([new Promise<void>(resolve => child.once("close", () => resolve())), Bun.sleep(5000)]);
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
