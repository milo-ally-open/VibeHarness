import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

export type ToolRuntime = "python" | "node" | "git";

/** Private, application-owned runtimes. Never modify the user's PATH. */
export function toolRuntimeRoot(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.VIBEHARNESS_TOOL_RUNTIME_ROOT) return resolve(env.VIBEHARNESS_TOOL_RUNTIME_ROOT);
  if (env.VIBEHARNESS_PROJECT_ROOT) return resolve(env.VIBEHARNESS_PROJECT_ROOT, "build", "tool-runtimes", `${process.platform}-${process.arch}`);
  return undefined;
}

export function bundledToolExecutable(tool: ToolRuntime, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = toolRuntimeRoot(env);
  if (!root) return undefined;
  const candidates = process.platform === "win32"
    ? { python: ["python/python.exe"], node: ["node/node.exe"], git: ["git/cmd/git.exe"] }
    : { python: ["python/bin/python3", "python/bin/python"], node: ["node/bin/node"], git: ["git/bin/git"] };
  return candidates[tool].map((candidate) => join(root, candidate)).find(existsSync);
}

export function assertBundledToolRuntimes(env: NodeJS.ProcessEnv = process.env): void {
  if (!env.VIBEHARNESS_TOOL_RUNTIME_ROOT) return;
  for (const tool of ["python", "node", "git"] as const) {
    if (!bundledToolExecutable(tool, env)) throw new Error(`The bundled ${tool} runtime is missing. Repair the VibeHarness installation.`);
  }
}

export function toolProcessEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base };
  const pathKeys = Object.keys(env).filter((key) => key.toLowerCase() === "path");
  const pathKey = pathKeys.includes("PATH") ? "PATH" : pathKeys[0] ?? "PATH";
  for (const key of pathKeys) if (key !== pathKey) delete env[key];
  const dirs = (["python", "node", "git"] as const).flatMap((tool) => {
    const executable = bundledToolExecutable(tool, base);
    return executable ? [dirname(executable)] : [];
  });
  // An inherited Python installation can otherwise override the bundled standard library.
  if (bundledToolExecutable("python", base)) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === "PYTHONHOME") delete env[key];
  }
  if (dirs.length) env[pathKey] = [...dirs, env[pathKey] ?? ""].join(delimiter);
  const git = bundledToolExecutable("git", base);
  const root = toolRuntimeRoot(base);
  if (git && root) {
    const gitRoot = join(root, "git");
    if (process.platform === "win32") {
      const native = ["ucrt64", "clangarm64", "mingw64"].find((name) => existsSync(join(gitRoot, name, "libexec", "git-core")));
      if (native) {
        env.GIT_EXEC_PATH = join(gitRoot, native, "libexec", "git-core");
        env[pathKey] = [join(gitRoot, native, "bin"), join(gitRoot, native, "usr", "bin"), env[pathKey] ?? ""].join(delimiter);
      }
    } else {
      const execPath = join(gitRoot, "libexec", "git-core");
      if (existsSync(execPath)) env.GIT_EXEC_PATH = execPath;
      if (existsSync(join(gitRoot, "etc", "gitconfig"))) env.GIT_CONFIG_SYSTEM = join(gitRoot, "etc", "gitconfig");
      const templates = join(gitRoot, "share", "git-core", "templates");
      if (existsSync(templates)) env.GIT_TEMPLATE_DIR = templates;
    }
  }
  return env;
}
