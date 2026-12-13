import { expect, it } from "bun:test";
import { flattenSessionSearchRows } from "../../../client/desktop/sessionSearchRows.js";

it("flattens grouped sessions into a header followed by ordered snippets", () => {
  const hits = [
    {
      sessionId: "first",
      title: "First session",
      updatedAt: "2026-01-01T00:00:00.000Z",
      snippets: [
        { text: "third", ranges: [], messageIndex: 3, role: "assistant" as const, prefix: false, suffix: false },
        { text: "first", ranges: [], messageIndex: 1, role: "user" as const, prefix: false, suffix: false },
      ],
    },
    {
      sessionId: "second",
      title: "Second session",
      updatedAt: "2026-01-02T00:00:00.000Z",
      snippets: [],
    },
  ];

  expect(flattenSessionSearchRows(hits).map((row) => [
    row.hit.sessionId,
    row.snippet?.messageIndex ?? null,
  ])).toEqual([
    ["first", null],
    ["first", 1],
    ["first", 3],
    ["second", null],
  ]);
});
