import { expect, test } from "bun:test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createRuntimeManifest } from "./manifest.js";

test("runtime manifests stay outside the source tree and cleanup their private temp directory", async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), "vibeharness-manifest-source-"));
  const sourcePath = join(sourceRoot, "vibeharness.agent.json");
  await writeFile(sourcePath, JSON.stringify({
    name: "@vibeharness/test-agent",
    version: "1.0.0",
    model: [{ name: "test.model", entry: "./model.ts" }],
    tool: [],
    context: [],
    loop: [],
  }));

  let runtime: Awaited<ReturnType<typeof createRuntimeManifest>> | undefined;
  try {
    runtime = await createRuntimeManifest(sourcePath, {
      "test.model": { enabled: false },
    });
    const runtimePath = resolve(runtime.path);
    const relativeToSource = relative(sourceRoot, runtimePath);
    expect(relativeToSource === ".." || relativeToSource.startsWith(`..${sep}`)).toBe(true);
    expect(dirname(runtimePath)).toContain("vibeharness-runtime-");
    expect(JSON.parse(await readFile(runtimePath, "utf8"))).toEqual({
      name: "@vibeharness/test-agent",
      version: "1.0.0",
      plugins: [{
        name: "test.model",
        entry: "./model.ts",
        config: { enabled: false },
      }],
    });
  } finally {
    await runtime?.cleanup();
    await rm(sourceRoot, { recursive: true, force: true });
  }
  await expect(access(runtime!.path)).rejects.toMatchObject({ code: "ENOENT" });
});
