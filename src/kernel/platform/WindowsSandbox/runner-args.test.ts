import { expect, test } from "bun:test";
import { buildRunnerArgv, parseRunnerArgv } from "./runner-args.js";

test("round-trips a host cancellation marker and private temp directory", () => {
  const invocation = {
    action: "run" as const,
    workspace: "C:\\workspace",
    writableRoots: [],
    protectedRoots: ["C:\\agent-src"],
    tempRoot: "C:\\local\\sandbox-temp",
    privateTemp: "C:\\local\\sandbox-temp\\mb-abc",
    cancelFile: "C:\\local\\sandbox-temp\\mb-abc\\cancel",
    mode: "workspace-write" as const,
    executable: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    args: ["-NoProfile", "-Command", "Write-Output ok"],
  };

  expect(parseRunnerArgv(buildRunnerArgv(invocation))).toEqual(invocation);
});

test("requires private temp and cancellation marker as a pair", () => {
  expect(() => parseRunnerArgv([
    "--workspace", "C:\\workspace",
    "--temp", "C:\\local\\sandbox-temp",
    "--cancel-file", "C:\\local\\sandbox-temp\\mb-abc\\cancel",
    "--mode", "workspace-write",
    "--", "cmd.exe",
  ])).toThrow("--private-temp and --cancel-file must be used together");
});
