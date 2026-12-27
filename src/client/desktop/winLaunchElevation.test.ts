import { expect, test } from "bun:test";
import {
  SECURITY_MANDATORY_HIGH_RID,
  SECURITY_MANDATORY_LOW_RID,
  SECURITY_MANDATORY_MEDIUM_RID,
  ensureExecutableNotLowIntegrity,
  formatIntegrityRid,
  formatWindowsCommandLine,
  getCurrentProcessIntegrityRid,
  parseIcaclsIntegrityRid,
  quoteWindowsArg,
  shouldAttemptWindowsElevation,
} from "./winLaunchElevation.js";

test("quoteWindowsArg and formatWindowsCommandLine quote spaces, quotes, and backslashes safely", () => {
  expect(quoteWindowsArg("--no-sandbox")).toBe("--no-sandbox");
  expect(quoteWindowsArg('C:\\Program Files\\VibeHarness\\main.cjs')).toBe('"C:\\Program Files\\VibeHarness\\main.cjs"');
  expect(quoteWindowsArg('val="a b"')).toBe('"val=\\"a b\\""');
  expect(formatWindowsCommandLine(["--no-sandbox", "E:\\my app\\main.cjs", "--vh-dev=1"])).toBe(
    '--no-sandbox "E:\\my app\\main.cjs" --vh-dev=1',
  );
});

test("shouldAttemptWindowsElevation triggers below High integrity unless skipped", () => {
  expect(shouldAttemptWindowsElevation({
    platform: "win32",
    selfRid: SECURITY_MANDATORY_LOW_RID,
    argv: ["--dev"],
    env: {},
  })).toBe(true);

  expect(shouldAttemptWindowsElevation({
    platform: "win32",
    selfRid: SECURITY_MANDATORY_MEDIUM_RID,
    argv: ["--dev"],
    env: {},
  })).toBe(true);

  expect(shouldAttemptWindowsElevation({
    platform: "win32",
    selfRid: SECURITY_MANDATORY_HIGH_RID,
    argv: ["--dev"],
    env: {},
  })).toBe(false);

  expect(shouldAttemptWindowsElevation({
    platform: "win32",
    selfRid: SECURITY_MANDATORY_LOW_RID,
    argv: ["--dev", "--no-elevate"],
    env: {},
  })).toBe(false);

  expect(shouldAttemptWindowsElevation({
    platform: "win32",
    selfRid: SECURITY_MANDATORY_LOW_RID,
    argv: ["--dev"],
    env: { VIBEHARNESS_NO_ELEVATE: "1" },
  })).toBe(false);

  expect(shouldAttemptWindowsElevation({
    platform: "linux",
    selfRid: SECURITY_MANDATORY_LOW_RID,
    argv: ["--dev"],
    env: {},
  })).toBe(false);
});

test("formatIntegrityRid formats Windows integrity levels clearly", () => {
  expect(formatIntegrityRid(0x1000)).toBe("Low (0x1000)");
  expect(formatIntegrityRid(0x2000)).toBe("Medium (0x2000)");
  expect(formatIntegrityRid(0x3000)).toBe("High / Administrator (0x3000)");
});

test("parseIcaclsIntegrityRid detects Windows mandatory integrity labels", () => {
  expect(parseIcaclsIntegrityRid("electron.exe Mandatory Label\\Low Mandatory Level:(I)(NW)")).toBe(0x1000);
  expect(parseIcaclsIntegrityRid("electron.exe Mandatory Label\\Medium Mandatory Level:(NW)")).toBe(0x2000);
  expect(parseIcaclsIntegrityRid("electron.exe Mandatory Label\\High Mandatory Level:(NW)")).toBe(0x3000);
  expect(parseIcaclsIntegrityRid("bun.exe BUILTIN\\Administrators:(I)(F)")).toBeUndefined();
});

test("ensureExecutableNotLowIntegrity repairs Low-labeled executables when launcher has Medium+ integrity", async () => {
  const calls: string[][] = [];
  const repaired = await ensureExecutableNotLowIntegrity({
    platform: "win32",
    executablePath: "E:\\app\\node_modules\\electron\\dist\\electron.exe",
    selfRid: SECURITY_MANDATORY_HIGH_RID,
    runIcacls: async (args) => {
      calls.push([...args]);
      return args.length === 1
        ? "electron.exe Mandatory Label\\Low Mandatory Level:(I)(NW)"
        : "Successfully processed 1 files";
    },
  });

  expect(repaired).toEqual({ status: "repaired", previousRid: 0x1000 });
  expect(calls).toEqual([
    ["E:\\app\\node_modules\\electron\\dist\\electron.exe"],
    ["E:\\app\\node_modules\\electron\\dist\\electron.exe", "/setintegritylevel", "Medium"],
    ["E:\\app\\node_modules\\electron\\dist", "/setintegritylevel", "Medium", "/T"],
  ]);

  const skipped = await ensureExecutableNotLowIntegrity({
    platform: "win32",
    executablePath: "E:\\app\\node_modules\\electron\\dist\\electron.exe",
    selfRid: SECURITY_MANDATORY_HIGH_RID,
    runIcacls: async () => "electron.exe BUILTIN\\Administrators:(I)(F)",
  });
  expect(skipped).toEqual({ status: "not-needed" });
});

test("getCurrentProcessIntegrityRid reads a valid RID on Windows x64", () => {
  const rid = getCurrentProcessIntegrityRid();
  if (process.platform === "win32") {
    expect(rid).toBeGreaterThanOrEqual(SECURITY_MANDATORY_LOW_RID);
  } else {
    expect(rid).toBe(0);
  }
});
