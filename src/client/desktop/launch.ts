import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const electronExecutable = createRequire(import.meta.url)("electron") as string;
const entry = resolve(root, "src/client/desktop/main.cjs");
const development = process.argv.includes("--dev");
const childEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  VIBEHARNESS_PROJECT_ROOT: root,
  VIBEHARNESS_BUN_EXECUTABLE: process.execPath,
  VIBEHARNESS_DEV_MODE: development ? "1" : "0",
};
// Electron sets this when it launches child Node processes. The integrated
// terminal can inherit it, which makes a later Electron launch run as Node and
// exit before the desktop app starts.
delete childEnvironment.ELECTRON_RUN_AS_NODE;
// Electron's sandbox cannot initialize in some restricted Windows dev shells
// and exits with Windows status 0x80000003 before loading the app. Keep the
// compatibility flag limited to the explicit development launch.
const electronArgs = development ? ["--no-sandbox", entry] : [entry];

const child = spawn(electronExecutable, electronArgs, {
  cwd: root,
  env: childEnvironment,
  stdio: "inherit",
});

child.once("error", (error) => {
  console.error(`Unable to start the Electron desktop app: ${error.message}`);
  process.exitCode = 1;
});

child.once("exit", (code, signal) => {
  if (code !== 0 || signal) console.error(`Electron exited with code ${code ?? "null"}${signal ? ` (signal ${signal})` : ""}.`);
  process.exitCode = code ?? (signal ? 1 : 0);
});
