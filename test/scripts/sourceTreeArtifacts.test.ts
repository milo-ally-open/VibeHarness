import { expect, test } from "bun:test";
import { sourceArtifactKind } from "../../scripts/build/sourceTreeArtifacts.js";

test("recognizes compiler outputs next to their TypeScript sources", () => {
  const siblings = new Set(["view.tsx", "worker.mts", "bridge.cts", "module.ts", "module.test.ts"]);
  for (const name of ["view.js", "view.jsx", "view.d.ts", "worker.mjs", "worker.d.mts", "bridge.cjs", "bridge.d.cts", "module.test.js"]) {
    expect(sourceArtifactKind(name, siblings)).toBe("paired");
  }
});

test("keeps authored JavaScript and declarations without matching sources", () => {
  const siblings = new Set(["host.ts", "other.cjs", "ambient.d.ts"]);
  for (const name of ["host.cjs", "other.cjs", "ambient.d.ts", "host.ts"]) {
    expect(sourceArtifactKind(name, siblings)).toBeUndefined();
  }
});

test("recognizes build metadata and source maps independently of siblings", () => {
  for (const name of ["project.tsbuildinfo", "view.js.map", "view.jsx.map", "worker.d.mts.map", ".vibeharness-runtime-123-abcd-1234.json"]) {
    expect(sourceArtifactKind(name, new Set())).toBe("generated");
  }
});
