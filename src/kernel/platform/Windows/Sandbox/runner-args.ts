/**
 * server 与 runner 共用的 argv 编解码；`--` 之后永远是完整 argv 数组。
 * buildWindowsCommandLine 的 MSVCRT 引用规则移植自 deepseek-harness
 * packages/subprocess/win32-process/src/process.ts（MIT, Copyright (c) 2026 DeepSeek）。
 */




export class SandboxRunnerArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxRunnerArgumentError";
  }
}

export type RunnerRunInvocation = {
  action: "run";
  workspace: string;
  writableRoots: string[];
  /** Agent implementation roots get an explicit inherited deny ACE. */
  protectedRoots: string[];
  /** null = --no-temp（不授予私有临时目录） */
  tempRoot: string | null;
  /** Per-run private temp directory selected by the trusted host. */
  privateTemp?: string;
  /** Host-owned cancellation marker, placed inside the temp root. */
  cancelFile?: string;
  mode: "workspace-write" | "read-only";
  executable: string;
  args: string[];
};

export type RunnerRevokeInvocation = {
  action: "revoke";
  workspace: string;
  writableRoots: string[];
  protectedRoots: string[];
};

export type RunnerInvocation = RunnerRunInvocation | RunnerRevokeInvocation;

export function buildRunnerArgv(invocation: RunnerInvocation): string[] {
  const argv = ["--workspace", invocation.workspace];
  for (const root of invocation.writableRoots) {
    argv.push("--writable", root);
  }
  for (const root of invocation.protectedRoots) {
    argv.push("--protected", root);
  }
  if (invocation.action === "revoke") {
    argv.push("--revoke");
    return argv;
  }
  if (invocation.tempRoot === null) {
    argv.push("--no-temp");
  } else {
    argv.push("--temp", invocation.tempRoot);
  }
  if (invocation.privateTemp !== undefined) argv.push("--private-temp", invocation.privateTemp);
  if (invocation.cancelFile !== undefined) argv.push("--cancel-file", invocation.cancelFile);
  argv.push("--mode", invocation.mode, "--", invocation.executable, ...invocation.args);
  return argv;
}

export function parseRunnerArgv(argv: string[]): RunnerInvocation {
  let workspace: string | undefined;
  let mode: string | undefined;
  let revoke = false;
  let tempRoot: string | null | undefined;
  let privateTemp: string | undefined;
  let cancelFile: string | undefined;
  const writableRoots: string[] = [];
  const protectedRoots: string[] = [];
  let command: string[] = [];
  let index = 0;

  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") {
      command = argv.slice(index + 1);
      break;
    }
    if (token === "--revoke") {
      revoke = true;
      continue;
    }
    if (token === "--no-temp") {
      tempRoot = null;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) {
      throw new SandboxRunnerArgumentError(`missing value after ${token}`);
    }
    index += 1;
    switch (token) {
      case "--workspace":
        workspace = value;
        break;
      case "--writable":
        writableRoots.push(value);
        break;
      case "--protected":
        protectedRoots.push(value);
        break;
      case "--temp":
        tempRoot = value;
        break;
      case "--cancel-file":
        cancelFile = value;
        break;
      case "--private-temp":
        privateTemp = value;
        break;
      case "--mode":
        mode = value;
        break;
      default:
        throw new SandboxRunnerArgumentError(`unknown argument: ${token}`);
    }
  }

  if (workspace === undefined) {
    throw new SandboxRunnerArgumentError("missing --workspace");
  }
  if (revoke) {
    return { action: "revoke", workspace, writableRoots, protectedRoots };
  }
  if (mode !== "workspace-write" && mode !== "read-only") {
    throw new SandboxRunnerArgumentError(`unknown mode: ${String(mode)}`);
  }
  if (tempRoot === undefined) {
    throw new SandboxRunnerArgumentError("missing --temp or --no-temp");
  }
  if ((cancelFile !== undefined || privateTemp !== undefined)
    && (tempRoot === null || cancelFile === undefined || privateTemp === undefined)) {
    throw new SandboxRunnerArgumentError("--private-temp and --cancel-file must be used together with --temp");
  }
  const executable = command[0];
  if (executable === undefined) {
    throw new SandboxRunnerArgumentError("missing command after --");
  }
  return {
    action: "run",
    workspace,
    writableRoots,
    protectedRoots,
    tempRoot,
    ...(privateTemp === undefined ? {} : { privateTemp }),
    ...(cancelFile === undefined ? {} : { cancelFile }),
    mode,
    executable,
    args: command.slice(1),
  };
}

/** MSVCRT 引用规则：argv 数组 → 命令行字符串，绝不做 shell 插值。 */
export function buildWindowsCommandLine(file: string, args: readonly string[]): string {
  return [file, ...args].map(quoteWindowsArg).join(" ");
}

function quoteWindowsArg(arg: string): string {
  if (arg.length > 0 && !/[\s"]/u.test(arg)) return arg;
  let result = '"';
  let backslashes = 0;
  for (const char of arg) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    if (char === '"') {
      result += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
      continue;
    }
    result += "\\".repeat(backslashes) + char;
    backslashes = 0;
  }
  result += "\\".repeat(backslashes * 2) + '"';
  return result;
}
