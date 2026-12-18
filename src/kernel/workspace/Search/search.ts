import { spawn } from "node:child_process";
import { childProcessEnvironment } from "../../platform/childEnvironment.js";
import { realpath } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { rgPath } from "@vscode/ripgrep";

export const SEARCH_TIMEOUT_MS = 30_000;
export const SEARCH_MAX_RESULTS = 500;
export const SEARCH_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const ignoredSearchGlobs = [
  ".git/**",
  ".hg/**",
  ".svn/**",
  ".vibeharness/**",
  "node_modules/**",
  "dist/**",
  "build/**",
  "out/**",
  ".venv/**",
  "venv/**",
  "__pycache__/**",
  "target/**",
  ".next/**",
  ".turbo/**",
  ".cache/**",
] as const;

export interface RipgrepResult {
  readonly code: number | null;
  readonly stderr: string;
  readonly stdout: string;
  readonly stoppedEarly: boolean;
  readonly timedOut: boolean;
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export async function resolveSearchRoot(
  workspaceRoot: string,
  protectedRoot: string,
  inputPath = ".",
): Promise<string> {
  if (isAbsolute(inputPath)) throw new Error("Search paths must be relative to the task workspace.");
  const workspace = await realpath(resolve(workspaceRoot));
  const protectedDirectory = await realpath(resolve(protectedRoot));
  const target = resolve(workspace, inputPath);
  if (!within(workspace, target)) throw new Error("Search path escapes the task workspace.");

  const actual = await realpath(target);
  if (!within(workspace, actual)) throw new Error("Search path resolves outside the task workspace.");
  if (within(protectedDirectory, actual)) {
    throw new Error("Agent implementation files are protected.");
  }

  return relative(workspace, actual).split(sep).join("/") || ".";
}

export async function runRipgrep(
  workspaceRoot: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
  onLine?: (line: string) => boolean | void,
): Promise<RipgrepResult> {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Search cancelled.", "AbortError");

  return await new Promise((resolveResult, reject) => {
    const child = spawn(rgPath, [...args], {
      cwd: workspaceRoot,
      env: childProcessEnvironment(),
      signal,
      windowsHide: true,
    });
    const decoder = new StringDecoder("utf8");
    let stderr = "";
    let stdout = "";
    let pending = "";
    let outputBytes = 0;
    let stoppedEarly = false;
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, SEARCH_TIMEOUT_MS);

    const finishError = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    const emitLine = (line: string): void => {
      if (stoppedEarly || !line) return;
      if (onLine?.(line) === false) {
        stoppedEarly = true;
        child.stdout?.destroy();
        child.kill();
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.byteLength;
      if (outputBytes > SEARCH_MAX_OUTPUT_BYTES) {
        finishError(new Error("Search output exceeded the 16 MiB safety limit."));
        child.kill();
        return;
      }
      const text = decoder.write(chunk);
      if (!onLine) {
        stdout += text;
        return;
      }
      const parts = (pending + text).split(/\r?\n/);
      pending = parts.pop() ?? "";
      for (const line of parts) emitLine(line);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finishError(error));
    child.on("close", (code) => {
      if (settled) return;
      clearTimeout(timer);
      if (timedOut) {
        finishError(new Error("Search timed out after 30 seconds."));
        return;
      }
      if (signal?.aborted) {
        finishError(signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Search cancelled.", "AbortError"));
        return;
      }
      if (onLine && !stoppedEarly) emitLine(pending + decoder.end());
      else if (!onLine) stdout += decoder.end();
      settled = true;
      resolveResult({ code, stderr, stdout, stoppedEarly, timedOut });
    });
  });
}

export function searchIgnoreArgs(
  workspaceRoot: string,
  protectedRoot: string,
): string[] {
  const patterns: string[] = [...ignoredSearchGlobs];
  const protectedRelative = relative(workspaceRoot, protectedRoot).split(sep).join("/");
  if (protectedRelative && within(workspaceRoot, protectedRoot)) {
    patterns.push(`${protectedRelative.replace(/[\\*?{}[\]]/g, "\\$&")}/**`);
  }
  return patterns.flatMap((pattern) => ["--glob", `!${pattern}`]);
}

export function displaySearchPath(workspaceRoot: string, path: string): string {
  const absolute = resolve(workspaceRoot, path);
  return relative(workspaceRoot, absolute).split(sep).join("/") || ".";
}
