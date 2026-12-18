import { readdir, rm } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sourceRoot = resolve(repositoryRoot, "src");
const generatedDirectories = new Set([
  "build",
  "dist",
  "out",
  "coverage",
  ".cache",
  ".vite",
]);
const generatedFiles = new Set([
  ".tsbuildinfo",
  ".js.map",
  ".d.ts.map",
]);
const generatedFilePatterns = [
  /^\.vibeharness-runtime-\d+-[0-9a-f-]+\.json$/i,
];
const violations: string[] = [];
const cleanStaleOutputs = process.argv.includes("--clean");

function isWithinSource(path: string): boolean {
  const pathFromSource = relative(sourceRoot, path);
  return pathFromSource !== ""
    && pathFromSource !== ".."
    && !pathFromSource.startsWith(`..${sep}`);
}

async function inspect(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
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

    if ([...generatedFiles].some((suffix) => entry.name.endsWith(suffix))
      || generatedFilePatterns.some((pattern) => pattern.test(entry.name))) {
      violations.push(path);
    }
  }
}

await inspect(sourceRoot);

if (violations.length > 0) {
  if (cleanStaleOutputs) {
    for (const path of violations) {
      if (!isWithinSource(path)) {
        throw new Error(`Refusing to clean a path outside src/: ${path}`);
      }
      await rm(path, { recursive: true, force: true });
    }
    console.info(`Removed ${violations.length} stale build outputs from src/.`);
  } else {
    throw new Error([
      "Compiled artifacts are not allowed under src/.",
      ...violations.map((path) => `- ${path}`),
      "Configure TypeScript and bundler outputs under the repository build/ directory.",
      "Use `bun scripts/assertSourceTreeClean.ts --clean` to remove stale generated files.",
    ].join("\n"));
  }
} else {
  console.info("Source tree contains no compiled output.");
}
