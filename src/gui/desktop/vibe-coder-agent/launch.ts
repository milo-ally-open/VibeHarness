import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const electronCli = resolve(root, "node_modules/electron/cli.js");
const entry = resolve(root, "src/gui/desktop/vibe-coder-agent/main.cjs");

const child = spawn(process.execPath, [electronCli, entry], {
  cwd: root,
  env: {
    ...process.env,
    VIBEHARNESS_PROJECT_ROOT: root,
    VIBEHARNESS_BUN_EXECUTABLE: process.execPath,
  },
  stdio: "inherit",
});

child.once("error", (error) => {
  console.error(`Unable to start the Electron desktop app: ${error.message}`);
  process.exitCode = 1;
});

child.once("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
