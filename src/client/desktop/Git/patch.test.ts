import { expect, test } from "bun:test";
import { isPatchNoiseRow, parsePatch } from "./patch.js";

test("Git diffs track both line numbers across hunks and hide headers", () => {
  const { rows } = parsePatch([
    "diff --git a/a b/a", "--- a/a", "+++ b/a", "@@ -2,2 +2,3 @@",
    " context", "-old", "+new", "+extra", "@@ -10 +11 @@", "-before", "+after",
  ].join("\n"));
  expect(rows.filter((row) => !isPatchNoiseRow(row))).toEqual([
    { kind: "ctx", text: "context", oldNo: 2, newNo: 2 },
    { kind: "del", text: "old", oldNo: 3 },
    { kind: "add", text: "new", newNo: 3 },
    { kind: "add", text: "extra", newNo: 4 },
    { kind: "del", text: "before", oldNo: 10 },
    { kind: "add", text: "after", newNo: 11 },
  ]);
});

test("large patches are bounded and plus signs inside hunks remain content", () => {
  const result = parsePatch("@@ -1 +1 @@\n+++ content\n" + "+line\n".repeat(6000));
  expect(result.rows[1]).toMatchObject({ kind: "add", text: "++ content", newNo: 1 });
  expect(result.rows).toHaveLength(5000);
  expect(result.omitted).toBeGreaterThan(0);
});
