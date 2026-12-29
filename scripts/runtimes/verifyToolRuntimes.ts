import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bundledToolExecutable, toolProcessEnvironment } from "../../src/kernel/runtimes/toolRuntime.js";

const output = resolve(process.argv[2] ?? "build/ci-package");
const candidates = [
  "win-unpacked/resources/tool-runtimes", "win-arm64-unpacked/resources/tool-runtimes",
  "linux-unpacked/resources/tool-runtimes", "linux-arm64-unpacked/resources/tool-runtimes",
  "mac/VibeHarness.app/Contents/Resources/tool-runtimes", "mac-arm64/VibeHarness.app/Contents/Resources/tool-runtimes",
];
const root = candidates.map((path) => join(output, path)).find(existsSync);
if (!root) throw new Error(`Packaged tool runtimes not found under ${output}.`);
const env = toolProcessEnvironment({ ...process.env, VIBEHARNESS_TOOL_RUNTIME_ROOT: root });
const temp = await mkdtemp(join(output, "vh-package-smoke-"));
try {
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = join(temp, "empty-gitconfig");
  const run = (tool: "python" | "node" | "git", args: string[]) => {
    const executable = bundledToolExecutable(tool, env);
    if (!executable) throw new Error(`Missing packaged ${tool}.`);
    const result = spawnSync(executable, args, { env, cwd: temp, encoding: "utf8", windowsHide: true });
    if (result.status !== 0) throw new Error(`${tool} failed: ${result.stderr || result.error}`);
    return result.stdout.trim();
  };
  console.log(run("python", ["-c", "import ssl, sqlite3, venv, ctypes, pip; print('Python OK')"]));
  console.log(run("node", ["-e", "console.log(require('node:crypto').randomBytes(4).toString('hex'))"]));
  run("git", ["init"]);
  run("git", ["-c", "user.name=Package Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Smoke test"]);
  console.log(run("git", ["log", "-1", "--format=%s"]));
} finally { await rm(temp, { recursive: true, force: true }); }
