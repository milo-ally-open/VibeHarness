import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { JobOutput } from "../runtimes/backgroundJobs.js";

export function isWithinDirectory(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep));
}

export async function resolveSandboxRoots(
  cwd: string, workspace: string, registered: readonly string[], protectedRoots: readonly string[],
) {
  const [root, current, writable, protectedPaths] = await Promise.all([
    realpath(workspace), realpath(cwd), Promise.all(registered.map((path) => realpath(path))),
    Promise.all(protectedRoots.map((path) => realpath(path))),
  ]);
  if (root !== current) throw new Error("Sandboxed commands must run at the selected workspace root.");
  if (writable.length && !writable.includes(root)) throw new Error("Sandboxed command target folder is not registered.");
  const roots = [...new Set([root, ...writable])];
  if (roots.some((path) => relative(path, "/") === "")) throw new Error("The filesystem root cannot be a writable workspace.");
  if (roots.some((path) => protectedPaths.some((protectedPath) => isWithinDirectory(protectedPath, path)))) {
    throw new Error("A writable workspace cannot be inside a protected directory.");
  }
  return { root, writable: roots, protectedPaths };
}

/** Capture bounded output and terminate the entire sandbox process group on cancellation. */
export async function runSandboxProcess(
  executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, onOutput?: JobOutput,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (signal?.aborted) throw new DOMException("The sandboxed command was cancelled.", "AbortError");
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const capture = () => {
      const chunks: Buffer[] = [];
      let size = 0;
      return {
        add(chunk: Buffer) {
          const remaining = 2 * 1024 * 1024 - size;
          if (remaining <= 0) return;
          const part = chunk.subarray(0, remaining);
          chunks.push(part);
          size += part.length;
        },
        text: () => Buffer.concat(chunks).toString("utf8") + (size >= 2 * 1024 * 1024 ? "\n[Output capture limit reached.]" : ""),
      };
    };
    const stdout = capture(), stderr = capture();
    child.stdout.on("data", (chunk: Buffer) => { stdout.add(chunk); onOutput?.("stdout", chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr.add(chunk); onOutput?.("stderr", chunk); });
    const abort = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ }
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.once("error", reject);
    child.once("close", (code) => {
      signal?.removeEventListener("abort", abort);
      resolve({ exitCode: code ?? 1, stdout: stdout.text(), stderr: stderr.text() });
    });
  });
}
