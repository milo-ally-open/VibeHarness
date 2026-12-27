import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SECURITY_MANDATORY_HIGH_RID,
  SECURITY_MANDATORY_MEDIUM_RID,
  ensureExecutableNotLowIntegrity,
  formatIntegrityRid,
  getCurrentProcessIntegrityRid,
  getProcessIntegrityRid,
  promptAndLaunchElevated,
  shouldAttemptWindowsElevation,
} from "./winLaunchElevation.js";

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
delete childEnvironment.ELECTRON_RUN_AS_NODE;
const electronArgs = development ? ["--no-sandbox", entry] : [entry];

async function run() {
  const selfRid = getCurrentProcessIntegrityRid();
  const integrityRepair = await ensureExecutableNotLowIntegrity({
    platform: process.platform,
    executablePath: electronExecutable,
    selfRid,
  });
  if (integrityRepair.status === "repaired") {
    console.info(
      `Restored Electron executable integrity level from ${formatIntegrityRid(integrityRepair.previousRid)} to Medium (0x2000).`,
    );
  } else if (integrityRepair.status === "failed") {
    console.warn(
      `Warning: Could not repair Low integrity label on '${electronExecutable}': ${integrityRepair.message}`,
    );
  }

  if (shouldAttemptWindowsElevation({
    platform: process.platform,
    selfRid,
    argv: process.argv,
    env: process.env,
  })) {
    const launcherArgs = [
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2).filter((arg) => arg !== "--auto-elevate"),
      "--no-elevate",
    ];
    const result = await promptAndLaunchElevated({
      executable: process.execPath,
      args: launcherArgs,
      cwd: root,
      selfRid,
      autoConfirm: process.argv.includes("--auto-elevate") || process.env.VIBEHARNESS_AUTO_ELEVATE === "1",
      hideWindow: true,
    });
    if (result.status === "launched") {
      if (result.spawnedIntegrityRid > 0 && result.spawnedIntegrityRid < SECURITY_MANDATORY_HIGH_RID) {
        console.warn(
          `Warning: VibeHarness launched with ${formatIntegrityRid(result.spawnedIntegrityRid)}; Computer Use may still be restricted on Administrator windows.`,
        );
      }
      process.exitCode = result.exitCode;
      return;
    }
    if (result.status === "failed") {
      console.error(`Unable to launch VibeHarness with full permissions: ${result.message}`);
      console.error("Pass --no-elevate (or VIBEHARNESS_NO_ELEVATE=1) to launch without elevation.");
      process.exitCode = 1;
      return;
    }
    console.warn(
      `Continuing with ${formatIntegrityRid(selfRid)}; Computer Use may be blocked by Windows UIPI on higher-privilege windows.`,
    );
  }

  const child = spawn(electronExecutable, electronArgs, {
    cwd: root,
    env: childEnvironment,
    // Electron's stdout is not reliably inherited by Bun on Windows terminals.
    // Pipe both streams explicitly so Agent and Vite startup diagnostics reach
    // the terminal that launched `bun run dev`.
    stdio: ["inherit", "pipe", "pipe"],
  });

  const spawnedRid = getProcessIntegrityRid(child.pid);
  if (spawnedRid > 0 && spawnedRid < SECURITY_MANDATORY_MEDIUM_RID) {
    console.error(
      `Warning: Electron (${child.pid}) launched at ${formatIntegrityRid(spawnedRid)}. `
      + "Workspace writes outside the VibeHarness directory may fail with EPERM.",
    );
  }

  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));

  child.once("error", (error) => {
    console.error(`Unable to start the Electron desktop app: ${error.message}`);
    process.exitCode = 1;
  });

  child.once("exit", (code, signal) => {
    if (code !== 0 || signal) console.error(`Electron exited with code ${code ?? "null"}${signal ? ` (signal ${signal})` : ""}.`);
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

void run();
