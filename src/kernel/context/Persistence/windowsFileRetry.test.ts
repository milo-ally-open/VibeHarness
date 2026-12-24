import { expect, test } from "bun:test";
import { retryWindowsFileOperation } from "./windowsFileRetry.js";

function failure(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

test("retries transient Windows open or rename failures and returns the result", async () => {
  const delays: number[] = [];
  let attempts = 0;
  const result = await retryWindowsFileOperation(async () => {
    if (++attempts < 4) throw failure(["EPERM", "EACCES", "EBUSY"][attempts - 1]!);
    return "written";
  }, { platform: "win32", wait: async (ms) => { delays.push(ms); } });
  expect(result).toBe("written");
  expect(delays).toEqual([40, 100, 200]);
});

test("stops retrying persistent permissions and preserves the original error", async () => {
  const error = failure("EPERM");
  let attempts = 0;
  await expect(retryWindowsFileOperation(async () => {
    attempts++;
    throw error;
  }, { platform: "win32", wait: async () => {} })).rejects.toBe(error);
  expect(attempts).toBe(6);
});

test("does not retry unrelated errors or errors on other platforms", async () => {
  for (const [platform, code] of [["linux", "EPERM"], ["win32", "ENOSPC"]] as const) {
    let attempts = 0;
    await expect(retryWindowsFileOperation(async () => {
      attempts++;
      throw failure(code);
    }, { platform, wait: async () => {} })).rejects.toThrow(code);
    expect(attempts).toBe(1);
  }
});
