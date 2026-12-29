import { expect, test } from "bun:test";
import { join } from "node:path";
import { discoverTests, testBatches, testEnvironment, testTargets } from "../../scripts/test/runTests.js";

test("test batches discover source files once and preserve their order", async () => {
  const files = await discoverTests(["test/scripts/runTests.test.ts", "test/scripts/runTests.test.ts"]);
  expect(files).toEqual(["./test/scripts/runTests.test.ts"]);
  expect(testBatches(["a", "b", "c"], 2)).toEqual([["a", "b"], ["c"]]);
  expect(() => testBatches([], 0)).toThrow(RangeError);
});

test("test discovery is anchored to source directories", () => {
  expect(testTargets(["src/kernel", "test/scripts/runTests.test.ts", "./test"])).toEqual([
    "./src/kernel", "./test/scripts/runTests.test.ts", "./test",
  ]);
  expect(testTargets([])).toEqual(["./src", "./scripts", "./test"]);
});

test("test runs use isolated application data without mutating the caller's environment", () => {
  const environment = {
    VIBEHARNESS_HOME: "personal",
    VIBEHARNESS_CONFIG_DIR: "personal-config",
    PATH: "bin",
    GIT_DIR: "personal-repository",
    git_index_file: "personal-index",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "commit.gpgsign",
    GIT_CONFIG_VALUE_0: "true",
  };
  const isolated = testEnvironment("test-root", environment, "test-cache");
  expect(isolated.VIBEHARNESS_HOME).toBe(join("test-root", "home"));
  expect(isolated.VIBEHARNESS_CONFIG_DIR).toBe(join("test-root", "config"));
  expect(isolated.XDG_CONFIG_HOME).toBe(join("test-root", "xdg-config"));
  expect(isolated.XDG_DATA_HOME).toBe(join("test-root", "data"));
  expect(isolated.VIBEHARNESS_MODULE_CACHE_DIR).toBe("test-cache");
  expect(isolated.GIT_DIR).toBeUndefined();
  expect(isolated.git_index_file).toBeUndefined();
  expect(isolated.GIT_CONFIG_COUNT).toBeUndefined();
  expect(isolated.GIT_CONFIG_KEY_0).toBeUndefined();
  expect(isolated.GIT_CONFIG_GLOBAL).toBe(join("test-root", "gitconfig"));
  expect(isolated.GIT_CONFIG_NOSYSTEM).toBe("1");
  expect(isolated.PATH).toBe("bin");
  expect(environment.VIBEHARNESS_HOME).toBe("personal");
});
