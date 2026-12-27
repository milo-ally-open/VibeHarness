import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** One timestamped log for all child processes, including non-interactive builds. */
export function createBuildLog(root: string, label: string) {
  const path = join(root, "build", "logs", `${label}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  mkdirSync(dirname(path), { recursive: true });
  const file = createWriteStream(path, { flags: "a" });
  const start = Date.now();
  function log(message: string) {
    const line = `[${((Date.now() - start) / 1000).toFixed(1)}s] ${message}\n`;
    process.stdout.write(line);
    file.write(line);
  }
  log(`Log file: ${path}`);
  async function run(name: string, command: string, args: string[], options: {
    cwd: string; env?: NodeJS.ProcessEnv; progress?: () => string;
  }) {
    const started = Date.now();
    log(`${name} started: ${command} ${args.join(" ")}`);
    const child = spawn(command, args, {
      cwd: options.cwd, env: options.env ?? process.env, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const [stream, kind] of [[child.stdout, "out"], [child.stderr, "err"]] as const) {
      if (stream) createInterface({ input: stream }).on("line", line => log(`${name} ${kind} | ${line}`));
    }
    const heartbeat = setInterval(() => {
      const detail = options.progress?.();
      log(`${name} still running (${Math.round((Date.now() - started) / 1000)}s, pid ${child.pid ?? "starting"})${detail ? ` — ${detail}` : ""}`);
    }, 10000);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`${name} failed (${code ?? signal})`)));
      });
      log(`${name} completed in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } finally { clearInterval(heartbeat); }
  }
  return { log, run, path, close: () => new Promise<void>(resolve => file.end(resolve)) };
}
