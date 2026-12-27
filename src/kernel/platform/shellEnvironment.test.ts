import { expect, test } from "bun:test";
import {
  buildShellCommandArgs,
  describeHostExecutionEnvironment,
  resolveHostShellProfile,
  unwrapRedundantShellWrapper,
} from "./shellEnvironment.js";

test("selects pwsh over powershell on Windows when both are present, else powershell", () => {
  const withPwsh = resolveHostShellProfile("auto", {
    platform: "win32",
    arch: "x64",
    homeDir: "C:\\Users\\Alice",
    resolveExecutable: (shell) => ({
      pwsh: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      cmd: "C:\\Windows\\System32\\cmd.exe",
    }[shell]),
  });
  expect(withPwsh.ok).toBe(true);
  if (withPwsh.ok) {
    expect(withPwsh.profile.shellKind).toBe("pwsh");
    expect(withPwsh.profile.availableShells).toEqual(["pwsh", "powershell", "cmd"]);
  }

  const withoutPwsh = resolveHostShellProfile("auto", {
    platform: "win32",
    arch: "x64",
    homeDir: "C:\\Users\\Alice",
    resolveExecutable: (shell) => ({
      powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      cmd: "C:\\Windows\\System32\\cmd.exe",
    }[shell]),
  });
  expect(withoutPwsh.ok).toBe(true);
  if (withoutPwsh.ok) {
    expect(withoutPwsh.profile.shellKind).toBe("powershell");
    expect(withoutPwsh.profile.availableShells).toEqual(["powershell", "cmd"]);
  }
});

test("detects native shells on macOS and Linux and rejects unavailable shells clearly", () => {
  const mac = resolveHostShellProfile("auto", {
    platform: "darwin",
    arch: "arm64",
    homeDir: "/Users/alice",
    env: { SHELL: "/bin/zsh" },
    resolveExecutable: (shell) => ({ zsh: "/bin/zsh", bash: "/bin/bash", sh: "/bin/sh" }[shell]),
  });
  expect(mac.ok).toBe(true);
  if (mac.ok) {
    expect(mac.profile.shellKind).toBe("zsh");
    expect(mac.profile.osName).toBe("macOS");
  }

  const linux = resolveHostShellProfile("auto", {
    platform: "linux",
    arch: "x64",
    homeDir: "/home/alice",
    env: { SHELL: "/bin/bash" },
    resolveExecutable: (shell) => ({ bash: "/bin/bash", sh: "/bin/sh" }[shell]),
  });
  expect(linux.ok).toBe(true);
  if (linux.ok) {
    expect(linux.profile.shellKind).toBe("bash");
    expect(linux.profile.osName).toBe("Linux");
  }

  const invalid = resolveHostShellProfile("zsh", {
    platform: "win32",
    arch: "x64",
    homeDir: "C:\\Users\\Alice",
    resolveExecutable: (shell) => ({ powershell: "C:\\Windows\\powershell.exe", cmd: "C:\\Windows\\cmd.exe" }[shell]),
  });
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) {
    expect(invalid.error).toContain('Requested shell "zsh" is not available on Windows');
  }
});

test("unwraps redundant nested shell wrappers without touching chained commands", () => {
  expect(
    unwrapRedundantShellWrapper(
      `powershell -NoProfile -Command "Get-ChildItem -LiteralPath 'C:\\Users\\Alice\\Downloads'"`,
      "powershell",
    ),
  ).toBe(`Get-ChildItem -LiteralPath 'C:\\Users\\Alice\\Downloads'`);

  expect(
    unwrapRedundantShellWrapper(
      `pwsh -NoLogo -NoProfile -c 'Write-Output "ok"'`,
      "pwsh",
    ),
  ).toBe(`Write-Output "ok"`);

  // Must not unwrap when there is trailing chained output outside the quotes.
  const chained = `powershell -Command "echo one"; echo two`;
  expect(unwrapRedundantShellWrapper(chained, "powershell")).toBe(chained);

  expect(unwrapRedundantShellWrapper(`bash -c "ls -la"`, "bash")).toBe("ls -la");
  expect(unwrapRedundantShellWrapper(`cmd /c "dir C:\\Users"`, "cmd")).toBe("dir C:\\Users");
});

test("builds UTF-16LE EncodedCommand with UTF-8 setup for PowerShell", () => {
  const args = buildShellCommandArgs(
    { shellKind: "powershell" },
    `powershell -NoProfile -Command "Get-ChildItem 'C:\\下载'"`,
  );
  expect(args.slice(0, 4)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  const decoded = Buffer.from(args[4]!, "base64").toString("utf16le");
  expect(decoded).toContain("[System.Text.UTF8Encoding]::new($false)");
  expect(decoded).toContain("$ProgressPreference = 'SilentlyContinue'");
  expect(decoded).toContain(`Get-ChildItem 'C:\\下载'`);
  expect(decoded).not.toContain("-NoProfile -Command");

  expect(buildShellCommandArgs({ shellKind: "cmd" }, "echo hi")).toEqual(["/d", "/s", "/c", "echo hi"]);
  expect(buildShellCommandArgs({ shellKind: "bash" }, "echo hi")).toEqual(["-c", "echo hi"]);
});

test("formats clear host OS and shell description for instructions and tool prompts", () => {
  const mac = resolveHostShellProfile("auto", {
    platform: "darwin",
    arch: "arm64",
    homeDir: "/Users/alice",
    resolveExecutable: (shell) => ({ zsh: "/bin/zsh", sh: "/bin/sh" }[shell]),
  });
  expect(mac.ok).toBe(true);
  if (mac.ok) {
    const text = describeHostExecutionEnvironment(mac.profile);
    expect(text).toContain("OS=macOS (darwin/arm64)");
    expect(text).toContain("Home=/Users/alice");
    expect(text).toContain("Zsh (/bin/zsh)");
  }
});
