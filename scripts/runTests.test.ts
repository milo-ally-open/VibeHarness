import { expect, test } from "bun:test";
import { join } from "node:path";
import { testEnvironment } from "./runTests.js";

test("test runs use isolated application data without mutating the caller's environment", () => {
  const environment = { VIBEHARNESS_HOME: "personal", VIBEHARNESS_CONFIG_DIR: "personal-config", PATH: "bin" };
  const isolated = testEnvironment("test-root", environment, "test-cache");
  expect(isolated.VIBEHARNESS_HOME).toBe(join("test-root", "home"));
  expect(isolated.VIBEHARNESS_CONFIG_DIR).toBe(join("test-root", "config"));
  expect(isolated.XDG_DATA_HOME).toBe(join("test-root", "data"));
  expect(isolated.VIBEHARNESS_MODULE_CACHE_DIR).toBe("test-cache");
  expect(isolated.PATH).toBe("bin");
  expect(environment.VIBEHARNESS_HOME).toBe("personal");
});
