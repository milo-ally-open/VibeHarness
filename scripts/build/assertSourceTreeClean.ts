import { readdir, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceArtifactKind } from "./sourceTreeArtifacts.js";

const repositoryRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const sourceRoot = resolve(repositoryRoot, "src");
const generatedDirectories = new Set([
  "build",
  "dist",
  "out",
  "coverage",
  ".cache",
  ".vite",
]);
const violations: string[] = [];
const pairedOutputs: string[] = [];
const cleanStaleOutputs = process.argv.includes("--clean");

function isWithinSource(path: string): boolean {
  const pathFromSource = relative(sourceRoot, path);
  return pathFromSource !== ""
    && pathFromSource !== ".."
    && !isAbsolute(pathFromSource)
    && !pathFromSource.startsWith(`..${sep}`);
}

async function inspect(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const path = resolve(directory, entry.name);

    if (entry.isDirectory()) {
      if (generatedDirectories.has(entry.name)) {
        violations.push(path);
        continue;
      }
      await inspect(path);
      continue;
    }

    if (!entry.isFile()) continue;
    const kind = sourceArtifactKind(entry.name, files);
    if (kind === "generated") violations.push(path);
    if (kind === "paired") pairedOutputs.push(path);
  }
}

await inspect(sourceRoot);

if (violations.length > 0 || pairedOutputs.length > 0) {
  if (cleanStaleOutputs) {
    for (const path of violations) {
      if (!isWithinSource(path)) {
        throw new Error(`Refusing to clean a path outside src/: ${path}`);
      }
      await rm(path, { recursive: true, force: true });
    }
    console.info(`Removed ${violations.length} stale build outputs from src/.`);
    if (pairedOutputs.length > 0) {
      throw new Error(["Review possible compiler output beside TypeScript sources before removing it:",
        ...pairedOutputs.map((path) => `- ${path}`)].join("\n"));
    }
  } else {
    throw new Error([
      "Compiled artifacts are not allowed under src/.",
      ...violations.map((path) => `- ${path}`),
      ...pairedOutputs.map((path) => `- ${path} (beside TypeScript source)`),
      "Configure TypeScript and bundler outputs under the repository build/ directory.",
      "Use `bun scripts/build/assertSourceTreeClean.ts --clean` to remove known generated files; review paired files manually.",
    ].join("\n"));
  }
} else {
  console.info("Source tree contains no compiled output.");
}
