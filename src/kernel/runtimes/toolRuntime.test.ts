import { expect, test } from "bun:test";
import { delimiter } from "node:path";
import { bundledToolExecutable, toolProcessEnvironment, toolRuntimeRoot } from "./toolRuntime.js";

test("runtime root is private and environment does not mutate the caller", () => {
  const env = { VIBEHARNESS_TOOL_RUNTIME_ROOT: "/private/runtime", PATH: "original" };
  expect(toolRuntimeRoot(env)).toBeDefined();
  expect(toolProcessEnvironment(env)).not.toBe(env);
  expect(env.PATH).toBe("original");
});

test.skipIf(!bundledToolExecutable("git"))("bundled tools take precedence on child PATH", () => {
  const env = toolProcessEnvironment({ ...process.env, PATH: "original" });
  const path = env[Object.keys(env).find((key) => key.toLowerCase() === "path")!];
  expect(path?.split(delimiter).at(-1)).toBe("original");
  expect(path?.split(delimiter).length).toBeGreaterThan(1);
});

test.skipIf(!bundledToolExecutable("python"))("bundled Python ignores inherited Python homes", () => {
  const env = toolProcessEnvironment({ ...process.env, PYTHONHOME: "invalid-python-home" });
  expect(env.PYTHONHOME).toBeUndefined();
});
