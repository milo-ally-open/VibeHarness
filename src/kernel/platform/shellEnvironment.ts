import { existsSync, statSync } from "node:fs";
import { homedir, platform as osPlatform } from "node:os";
import { resolveExecutableOnPath } from "./WindowsSandbox/runner-args.js";

export type ShellKind = "pwsh" | "powershell" | "cmd" | "zsh" | "bash" | "sh";
export type RequestedShell = "auto" | ShellKind;

export interface HostShellProfile {
  readonly platform: NodeJS.Platform;
  readonly osName: string;
  readonly arch: string;
  readonly homeDir: string;
  readonly shellKind: ShellKind;
  readonly executable: string;
  readonly displayName: string;
  readonly availableShells: readonly ShellKind[];
}

export interface HostShellOptions {
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly resolveExecutable?: (name: string) => string | undefined;
}

export type HostShellResolution =
  | { readonly ok: true; readonly profile: HostShellProfile }
  | { readonly ok: false; readonly error: string };

const SHELL_DISPLAY_NAMES: Record<ShellKind, string> = {
  pwsh: "PowerShell 7+ (pwsh)",
  powershell: "Windows PowerShell (powershell.exe)",
  cmd: "Windows Command Prompt (cmd.exe)",
  zsh: "Zsh (/bin/zsh)",
  bash: "Bash",
  sh: "POSIX sh (/bin/sh)",
};

const POSIX_DEFAULT_PATHS: Partial<Record<ShellKind, readonly string[]>> = {
  zsh: ["/bin/zsh", "/usr/bin/zsh"],
  bash: ["/bin/bash", "/usr/bin/bash"],
  sh: ["/bin/sh", "/usr/bin/sh"],
};

const executableCache = new Map<string, Map<ShellKind, string | undefined>>();

function osDisplayName(platform: NodeJS.Platform): string {
  switch (platform) {
    case "win32":
      return "Windows";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return platform;
  }
}

function environmentCacheKey(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  return [
    platform,
    env.PATH ?? env.Path ?? "",
    env.SystemRoot ?? env.SYSTEMROOT ?? "",
    env.ComSpec ?? env.COMSPEC ?? "",
    env.SHELL ?? "",
  ].join("\0");
}

function isFileExecutable(candidate: string | undefined): candidate is string {
  if (!candidate) return false;
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function findShellExecutable(
  shell: ShellKind,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  customResolver?: (name: string) => string | undefined,
): string | undefined {
  if (customResolver) {
    return customResolver(shell);
  }
  if (platform === "win32") {
    if (shell === "pwsh") return resolveExecutableOnPath("pwsh.exe", env, "win32");
    if (shell === "powershell") return resolveExecutableOnPath("powershell.exe", env, "win32");
    if (shell === "cmd") {
      const comSpec = env.ComSpec ?? env.COMSPEC;
      if (isFileExecutable(comSpec)) return comSpec;
      return resolveExecutableOnPath("cmd.exe", env, "win32");
    }
    return undefined;
  }

  if (shell !== "zsh" && shell !== "bash" && shell !== "sh") {
    return undefined;
  }
  const envShell = env.SHELL?.trim();
  if (envShell && (envShell === shell || envShell.endsWith(`/${shell}`)) && isFileExecutable(envShell)) {
    return envShell;
  }
  for (const fallbackPath of POSIX_DEFAULT_PATHS[shell] ?? []) {
    if (isFileExecutable(fallbackPath)) return fallbackPath;
  }
  return resolveExecutableOnPath(shell, env, platform);
}

function detectAvailableExecutables(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  customResolver?: (name: string) => string | undefined,
): Map<ShellKind, string | undefined> {
  if (!customResolver) {
    const cacheKey = environmentCacheKey(platform, env);
    const cached = executableCache.get(cacheKey);
    if (cached) return cached;
  }

  const order: readonly ShellKind[] = platform === "win32"
    ? ["pwsh", "powershell", "cmd"]
    : platform === "darwin"
      ? ["zsh", "bash", "sh"]
      : ["bash", "zsh", "sh"];

  const detected = new Map<ShellKind, string | undefined>();
  for (const shell of order) {
    detected.set(shell, findShellExecutable(shell, platform, env, customResolver));
  }

  if (!customResolver) {
    const cacheKey = environmentCacheKey(platform, env);
    if (executableCache.size > 32) executableCache.clear();
    executableCache.set(cacheKey, detected);
  }
  return detected;
}

function pickDefaultShellKind(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  detected: ReadonlyMap<ShellKind, string | undefined>,
): ShellKind | undefined {
  const candidates: ShellKind[] = [];
  if (platform === "win32") {
    candidates.push("pwsh", "powershell", "cmd");
  } else {
    const userShell = env.SHELL?.trim() ?? "";
    const envBase = userShell.split("/").pop();
    if (envBase === "zsh" || envBase === "bash" || envBase === "sh") {
      candidates.push(envBase);
    }
    if (platform === "darwin") {
      candidates.push("zsh", "bash", "sh");
    } else {
      candidates.push("bash", "zsh", "sh");
    }
  }
  for (const candidate of candidates) {
    if (detected.get(candidate)) return candidate;
  }
  return undefined;
}

/** Resolves host OS info and the best native shell (memoized for host default environment). */
export function resolveHostShellProfile(
  requestedShell: RequestedShell = "auto",
  options: HostShellOptions = {},
): HostShellResolution {
  const platform = options.platform ?? osPlatform();
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const detected = detectAvailableExecutables(platform, env, options.resolveExecutable);
  const availableShells = [...detected.entries()]
    .filter((entry): entry is [ShellKind, string] => Boolean(entry[1]))
    .map(([kind]) => kind);

  const selectedKind = requestedShell === "auto"
    ? pickDefaultShellKind(platform, env, detected)
    : requestedShell;

  if (!selectedKind) {
    return {
      ok: false,
      error: `No supported shell executable could be located on ${osDisplayName(platform)} (${arch}).`,
    };
  }

  const executable = detected.get(selectedKind);
  if (!executable) {
    const availableText = availableShells.length > 0 ? availableShells.join(", ") : "none";
    return {
      ok: false,
      error: `Requested shell "${requestedShell}" is not available on ${osDisplayName(platform)} (${arch}). Available shells: ${availableText}.`,
    };
  }

  return {
    ok: true,
    profile: {
      platform,
      osName: osDisplayName(platform),
      arch,
      homeDir,
      shellKind: selectedKind,
      executable,
      displayName: SHELL_DISPLAY_NAMES[selectedKind],
      availableShells,
    },
  };
}

/** Convenience wrapper that detects the default host shell profile or throws a descriptive error. */
export function detectHostShellProfile(options: HostShellOptions = {}): HostShellProfile {
  const resolved = resolveHostShellProfile("auto", options);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }
  return resolved.profile;
}

function unquoteWholeCommandToken(raw: string, quoteStyle: "powershell" | "posix" | "cmd"): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const quote = trimmed[0];
  if (quote !== '"' && quote !== "'") {
    // Only unwrap bare tokens when there are no shell chaining operators or line breaks.
    if (/[\r\n|&;<>]/u.test(trimmed)) return undefined;
    return trimmed;
  }
  let index = 1;
  let unescaped = "";
  while (index < trimmed.length) {
    const ch = trimmed[index]!;
    if (ch === quote) {
      // Check doubled quote escape in PowerShell single-quoted strings (`''`)
      if (quoteStyle === "powershell" && quote === "'" && trimmed[index + 1] === "'") {
        unescaped += "'";
        index += 2;
        continue;
      }
      // Must consume the entire remainder (nothing trailing after closing quote)
      if (trimmed.slice(index + 1).trim().length > 0) {
        return undefined;
      }
      return unescaped;
    }
    if (quote === '"' && quoteStyle !== "cmd") {
      if (quoteStyle === "powershell" && ch === "`" && index + 1 < trimmed.length) {
        unescaped += trimmed[index + 1]!;
        index += 2;
        continue;
      }
      if (quoteStyle === "posix" && ch === "\\" && index + 1 < trimmed.length) {
        unescaped += trimmed[index + 1]!;
        index += 2;
        continue;
      }
    }
    unescaped += ch;
    index += 1;
  }
  return undefined;
}

/**
 * Unwraps redundant nested shell wrappers (such as `powershell -NoProfile -Command "..."`
 * when executing inside PowerShell, or `bash -c "..."` inside Bash) so only one shell starts.
 */
export function unwrapRedundantShellWrapper(command: string, shellKind: ShellKind): string {
  const trimmed = command.trim();
  if (!trimmed) return command;

  if (shellKind === "pwsh" || shellKind === "powershell") {
    const psMatch = /^(?:(?:pwsh|powershell)(?:\.exe)?)\s+((?:-(?:nologo|noprofile|noninteractive|nop|noni)\s+)*)(?:-(?:command|c))\s+([\s\S]+)$/i.exec(trimmed);
    if (psMatch?.[2]) {
      const unwrapped = unquoteWholeCommandToken(psMatch[2], "powershell");
      if (unwrapped !== undefined && unwrapped.trim().length > 0) {
        return unwrapped;
      }
    }
  } else if (shellKind === "cmd") {
    const cmdMatch = /^(?:cmd(?:\.exe)?)\s+(?:\/[ds]\s+)*\/c\s+([\s\S]+)$/i.exec(trimmed);
    if (cmdMatch?.[1]) {
      const unwrapped = unquoteWholeCommandToken(cmdMatch[1], "cmd");
      if (unwrapped !== undefined && unwrapped.trim().length > 0) {
        return unwrapped;
      }
    }
  } else {
    const posixMatch = /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh)\s+(?:-[lc]+\s+)+([\s\S]+)$/.exec(trimmed);
    if (posixMatch?.[1]) {
      const unwrapped = unquoteWholeCommandToken(posixMatch[1], "posix");
      if (unwrapped !== undefined && unwrapped.trim().length > 0) {
        return unwrapped;
      }
    }
  }

  return command;
}

function encodePowerShellCommandUtf16Le(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** Builds clean, encoding-safe shell arguments and normalizes nested shell wrappers. */
export function buildShellCommandArgs(
  profile: Pick<HostShellProfile, "shellKind">,
  rawCommand: string,
): readonly string[] {
  const command = unwrapRedundantShellWrapper(rawCommand, profile.shellKind);
  if (profile.shellKind === "pwsh" || profile.shellKind === "powershell") {
    // Force UTF-8 stdio and default file output encodings so non-ASCII paths/text never turn into mojibake.
    const preamble = [
      "$ProgressPreference = 'SilentlyContinue'",
      "$utf8 = [System.Text.UTF8Encoding]::new($false)",
      "[Console]::InputEncoding = $utf8",
      "[Console]::OutputEncoding = $utf8",
      "$OutputEncoding = $utf8",
      "$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'",
      "$PSDefaultParameterValues['Set-Content:Encoding'] = 'utf8'",
      "$PSDefaultParameterValues['Add-Content:Encoding'] = 'utf8'",
    ].join("; ");
    const fullScript = `${preamble}\n${command}`;
    return [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      encodePowerShellCommandUtf16Le(fullScript),
    ];
  }
  if (profile.shellKind === "cmd") {
    return ["/d", "/s", "/c", command];
  }
  return ["-c", command];
}

/** Formats concise host OS and shell guidance so the agent emits native commands directly. */
export function describeHostExecutionEnvironment(profile: HostShellProfile): string {
  const availableText = profile.availableShells.join(",");
  const tip = profile.platform === "win32"
    ? `Run native PowerShell commands directly (no powershell/bash wrappers); shells=${availableText}.`
    : `Run native ${profile.shellKind} commands directly (no nested shell wrappers); shells=${availableText}.`;
  return `Host environment: OS=${profile.osName} (${profile.platform}/${profile.arch}), Home=${profile.homeDir}, DefaultShell=${profile.displayName}. ${tip}`;
}
