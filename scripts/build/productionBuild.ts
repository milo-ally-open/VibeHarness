import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createBuildLog } from "./buildLogging.js";
import { hasValidGuiBuildCache, invalidateGuiBuildCache, writeGuiBuildCache } from "./guiBuildCache.js";

const root = resolve(import.meta.dir, "../..");
const log = createBuildLog(root, "build");

// Hash file contents in a stable order. A cache hit never skips a changed source or lockfile.
async function fingerprint() {
  const paths: string[] = [];
  async function walk(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (["node_modules", "build", "dist", ".git", ".cache"].includes(entry.name)) continue;
      const relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(join(dir, entry.name), relative);
      else if (entry.isFile()) paths.push(relative);
    }
  }
  await walk(join(root, "src"), "src");
  for (const name of ["package.json", "bun.lock", "tsconfig.json", "tsconfig.base.json", "tsconfig.gui.json",
    "tsconfig.tests.json", "scripts/build/productionBuild.ts", "scripts/build/guiBuildCache.ts"]) paths.push(name);
  paths.sort();
  const hash = createHash("sha256");
  for (let index = 0; index < paths.length; index += 32) {
    const batch = paths.slice(index, index + 32);
    const contents = await Promise.all(batch.map(path => Bun.file(join(root, path)).arrayBuffer()));
    for (let i = 0; i < batch.length; i++) hash.update(batch[i]!).update("\0").update(Buffer.from(contents[i]!)).update("\0");
  }
  hash.update(JSON.stringify([Bun.version, process.env.NODE_ENV, ...Object.entries(process.env).filter(([key]) => key.startsWith("VITE_")).sort()]));
  return hash.digest("hex");
}

try {
  const hash = await fingerprint();
  const stamp = join(root, "build", "gui-build-cache.json");
  const output = join(root, "build", "gui");
  const cached = await hasValidGuiBuildCache(stamp, output, hash);
  log.log(`GUI and source fingerprint ${hash}; cache ${cached ? "hit" : "miss"}`);
  // A failed or interrupted bundle must not leave a stamp for old output.
  if (!cached) await invalidateGuiBuildCache(stamp);
  const tasks = [
    log.run("TypeScript projects", process.execPath, ["./node_modules/typescript/bin/tsc", "-b"], { cwd: root }),
  ];
  if (!cached) {
    tasks.push(log.run("GUI typecheck", process.execPath, ["run", "gui:check"], { cwd: root }));
    tasks.push(log.run("GUI bundle", process.execPath, ["run", "gui:build"], { cwd: root }));
  }
  // Wait for every child even if one fails, so no orphan build processes remain.
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  if (!existsSync(join(root, "build", "gui", "index.html"))) throw new Error("GUI output is missing.");
  await log.run("Source tree validation", process.execPath, ["./scripts/build/assertSourceTreeClean.ts"], { cwd: root });
  if (await fingerprint() !== hash) {
    await invalidateGuiBuildCache(stamp);
    throw new Error("Build inputs changed during the build. Run the build again.");
  }
  if (!cached) await writeGuiBuildCache(stamp, output, hash);
  log.log("Build completed.");
} catch (error) {
  log.log(String(error));
  process.exitCode = 1;
} finally { await log.close(); }
