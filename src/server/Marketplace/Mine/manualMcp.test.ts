import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listManualMcpMarkers,
  readManualMcpMarker,
  removeManualMcpMarker,
  writeManualMcpMarker,
} from "./manualMcp.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("manual MCP ownership markers persist scope and remove only the matching owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-mcp-"));
  roots.push(root);
  const markerDirectory = join(root, "markers");
  await mkdir(markerDirectory, { recursive: true });

  await writeManualMcpMarker({ markerDirectory, id: "manual-docs", scope: "workspace" });
  const created = await readManualMcpMarker(markerDirectory, "manual-docs");
  expect(created).toMatchObject({ id: "manual-docs", scope: "workspace" });
  await writeManualMcpMarker({ markerDirectory, id: "manual-docs", scope: "user" });
  const updated = await readManualMcpMarker(markerDirectory, "manual-docs");
  expect(updated?.scope).toBe("user");
  expect(updated?.addedAt).toBe(created?.addedAt);
  expect((await listManualMcpMarkers(markerDirectory)).map((marker) => marker.id)).toEqual(["manual-docs"]);

  expect(await removeManualMcpMarker({ markerDirectory, id: "manual-docs", scope: "workspace" })).toBe(false);
  expect(await removeManualMcpMarker({ markerDirectory, id: "manual-docs", scope: "user" })).toBe(true);
  expect(await readManualMcpMarker(markerDirectory, "manual-docs")).toBeUndefined();
});

test("manual MCP marker listing ignores corrupt and traversal-shaped files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-mcp-invalid-"));
  roots.push(root);
  const markerDirectory = join(root, "markers");
  await mkdir(markerDirectory, { recursive: true });
  await writeFile(join(markerDirectory, "manual-mcp-broken.json"), "{");
  await writeFile(join(markerDirectory, "manual-mcp-..-escape.json"), JSON.stringify({
    id: "..-escape", scope: "user", addedAt: new Date().toISOString(),
  }));

  expect(await listManualMcpMarkers(markerDirectory)).toEqual([]);
});
