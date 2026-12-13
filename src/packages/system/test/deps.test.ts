import { describe, expect, it } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const kernelDir = join(resolve(import.meta.dir, "../../.."), "packages");

/**
 * Direction: a package may only depend on the packages listed on its row.
 * A new package must add its own row here first — that is the point of this test:
 * the dependency shape is a design decision, not an accident of convenience.
 */
const allowed: Record<string, readonly string[]> = {
  system: [],
  model: ["system"],
  tool: ["system", "model"],
  context: ["system", "model"],
  loop: ["system", "model", "tool", "context"],
  runtime: ["system", "model", "tool", "context", "loop"],
  sdk: ["system", "model", "tool", "context", "loop", "runtime"],
};

async function loadGraph(): Promise<Map<string, string[]>> {
  const graph = new Map<string, string[]>();
  for (const entry of await readdir(kernelDir)) {
    const manifest = JSON.parse(await readFile(join(kernelDir, entry, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const dependencies = Object.keys(manifest.dependencies ?? {})
      .filter((name) => name.startsWith("@vibeharness/"))
      .map((name) => name.slice("@vibeharness/".length));
    graph.set(entry, dependencies);
  }
  return graph;
}

function findCycle(graph: Map<string, string[]>): string[] | undefined {
  const visiting = new Set<string>();
  const done = new Set<string>();
  const walk = (node: string, path: string[]): string[] | undefined => {
    if (done.has(node)) return undefined;
    const seenAt = path.indexOf(node);
    if (seenAt >= 0) return [...path.slice(seenAt), node];
    if (visiting.has(node)) return [...path, node];
    visiting.add(node);
    for (const dependency of graph.get(node) ?? []) {
      const cycle = walk(dependency, [...path, node]);
      if (cycle) return cycle;
    }
    visiting.delete(node);
    done.add(node);
    return undefined;
  };
  for (const node of graph.keys()) {
    const cycle = walk(node, []);
    if (cycle) return cycle;
  }
  return undefined;
}

describe("package dependency shape", () => {
  it("declares every kernel package as a deliberate dependency decision", async () => {
    const graph = await loadGraph();
    expect([...graph.keys()].sort()).toEqual(Object.keys(allowed).sort());
  });

  it("only depends on the packages its row allows", async () => {
    const graph = await loadGraph();
    for (const [name, dependencies] of graph) {
      const permitted = allowed[name];
      if (!permitted) throw new Error(`Package '${name}' has no row in the allowed dependency map.`);
      for (const dependency of dependencies) {
        expect({ package: name, dependency, permitted: permitted.includes(dependency) }).toEqual({
          package: name,
          dependency,
          permitted: true,
        });
      }
    }
  });

  it("stays acyclic", async () => {
    const cycle = findCycle(await loadGraph());
    expect(cycle).toBeUndefined();
  });

  it("keeps the system kernel free of workspace dependencies", async () => {
    const graph = await loadGraph();
    expect(graph.get("system")).toEqual([]);
  });
});
