import { expect, test } from "bun:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isCachedBundleParseFailure, startWithCachedBundleRecovery } = require("./agentServerStartup.cjs") as {
  isCachedBundleParseFailure(error: unknown): boolean;
  startWithCachedBundleRecovery<T>(
    start: (workspace: string) => Promise<T>,
    workspace: string,
    options?: { delayMs?: number; pause?: (milliseconds: number) => Promise<void> },
  ): Promise<T>;
};

test("recognizes only truncated generated bundle parse failures", () => {
  expect(isCachedBundleParseFailure(new Error(
    "SyntaxError: Unexpected end of script at E:\\app\\node_modules\\.vibeharness-cache\\abc\\module-old.js:410",
  ))).toBe(true);
  expect(isCachedBundleParseFailure(new Error("Unexpected end of script in src/server/server.ts"))).toBe(false);
  expect(isCachedBundleParseFailure(new Error("ECONNRESET"))).toBe(false);
});

test("rebuilds once after a cached bundle parse failure and returns the recovered server", async () => {
  const attempts: string[] = [];
  const result = await startWithCachedBundleRecovery(async (workspace) => {
    attempts.push(workspace);
    if (attempts.length === 1) {
      throw new Error(
        "SyntaxError: Unexpected end of script at E:\\app\\node_modules\\.vibeharness-cache\\abc\\module-old.js:410",
      );
    }
    return { workspace, ready: true };
  }, "E:\\projects\\demo", { pause: async () => undefined });

  expect(result).toEqual({ workspace: "E:\\projects\\demo", ready: true });
  expect(attempts).toEqual(["E:\\projects\\demo", "E:\\projects\\demo"]);
});

test("does not retry unrelated workspace startup failures", async () => {
  let attempts = 0;
  await expect(startWithCachedBundleRecovery(async () => {
    attempts += 1;
    throw new Error("Agent configuration is invalid.");
  }, "E:\\projects\\demo", { pause: async () => undefined })).rejects.toThrow("Agent configuration is invalid.");
  expect(attempts).toBe(1);
});
