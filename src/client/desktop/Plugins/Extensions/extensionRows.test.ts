import { expect, test } from "bun:test";
import { filterExtensionRows } from "./extensionRows.js";

const extensions = [
  { id: "builtin-tools", name: "Built-in tools", source: "builtin", tools: ["read"] },
  { id: "local-review", name: "Local review", source: "user", tools: ["review"] },
  { id: "workspace-docs", name: "Workspace docs", source: "workspace", tools: ["docs"] },
] as const;

test("official channel shows loaded built-ins while mine keeps user extensions", () => {
  expect(filterExtensionRows(extensions, "official", "").map((item) => item.id))
    .toEqual(["builtin-tools"]);
  expect(filterExtensionRows(extensions, "mine", "").map((item) => item.id))
    .toEqual(["local-review", "workspace-docs"]);
  expect(filterExtensionRows(extensions, "community", "")).toEqual([]);
});

test("extension search matches names, ids, and registered tool names", () => {
  expect(filterExtensionRows(extensions, "mine", "workspace").map((item) => item.id))
    .toEqual(["workspace-docs"]);
  expect(filterExtensionRows(extensions, "official", "read").map((item) => item.id))
    .toEqual(["builtin-tools"]);
});
