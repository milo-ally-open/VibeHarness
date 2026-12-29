import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../I18n/i18n.js";
import {
  aggregateChangedCheckpointFiles,
  buildChangedFileTree,
  changedCheckpointFiles,
  groupCheckpointsByTurn,
  isCodeDiffFile,
  splitCheckpointPath,
  type CheckpointEntry,
} from "./checkpointDiff.js";
import { formatMessageTimestamp } from "./messageTimestamp.js";
import { TurnCheckpointCard } from "./turnCheckpointCard.js";

test("splits file paths into muted directory prefix and filename", () => {
  expect(splitCheckpointPath("src/client/desktop/main.tsx")).toEqual({
    dir: "src/client/desktop/",
    name: "main.tsx",
  });
  expect(splitCheckpointPath("README.md")).toEqual({
    dir: "",
    name: "README.md",
  });
});

test("excludes binary, office, and media files from code diff tracking and builds changed file tree", () => {
  expect(isCodeDiffFile("src/app.ts")).toBe(true);
  expect(isCodeDiffFile("README.md")).toBe(true);
  expect(isCodeDiffFile("docs/report.docx")).toBe(false);
  expect(isCodeDiffFile("assets/logo.png")).toBe(false);
  expect(isCodeDiffFile("data/sheet.xlsx")).toBe(false);
  expect(isCodeDiffFile("slides/deck.pptx")).toBe(false);

  const cp: CheckpointEntry = {
    id: "cp-filter",
    createdAt: "2026-12-29T10:00:00.000Z",
    status: "complete",
    files: [
      { path: "src/app.ts", restorable: true, changed: true, added: 5, removed: 2 },
      { path: "docs/report.docx", restorable: true, changed: true, added: 1, removed: 0 },
      { path: "assets/shot.png", restorable: true, changed: true },
    ],
  };
  expect(changedCheckpointFiles(cp).map((file) => file.path)).toEqual(["src/app.ts"]);
  const aggregated = aggregateChangedCheckpointFiles([cp]);
  expect(aggregated).toEqual([{ checkpointId: "cp-filter", path: "src/app.ts", added: 5, removed: 2 }]);
  const tree = buildChangedFileTree(aggregated);
  expect(tree[0]).toMatchObject({ kind: "dir", name: "src" });
});

test("associates checkpoints with turns by runId and timestamp fallback", () => {
  const turns = [
    { runId: "run-1", startedAt: "2026-12-29T10:00:00.000Z" },
    { runId: "run-2", startedAt: "2026-12-29T10:05:00.000Z" },
  ];
  const messages = [
    { role: "user", content: "First", createdAt: "2026-12-29T10:00:00.000Z" },
    { role: "assistant", content: "Done 1", createdAt: "2026-12-29T10:01:00.000Z" },
    { role: "user", content: "Second", createdAt: "2026-12-29T10:05:00.000Z" },
    { role: "assistant", content: "Done 2", createdAt: "2026-12-29T10:06:00.000Z" },
  ];
  const checkpoints: CheckpointEntry[] = [
    {
      id: "cp-1",
      runId: "run-1",
      createdAt: "2026-12-29T10:00:30.000Z",
      status: "complete",
      files: [{ path: "a.ts", restorable: true, changed: true, added: 2, removed: 1 }],
    },
    {
      id: "cp-2",
      createdAt: "2026-12-29T10:05:30.000Z",
      status: "complete",
      files: [{ path: "b.ts", restorable: true, changed: true, added: 5, removed: 0 }],
    },
  ];
  const grouped = groupCheckpointsByTurn(turns, messages, checkpoints, 2);
  expect(grouped.get(0)?.map((cp) => cp.id)).toEqual(["cp-1"]);
  expect(grouped.get(1)?.map((cp) => cp.id)).toEqual(["cp-2"]);

  const tailGrouped = groupCheckpointsByTurn(
    turns,
    messages.slice(2),
    checkpoints,
    1,
  );
  expect(tailGrouped.get(0)?.map((cp) => cp.id)).toEqual(["cp-2"]);

  // Regression: server turn.startedAt can precede userMessage.createdAt by a few ms;
  // checkpoint.createdAt must still anchor the checkpoint to the current turn, not the previous turn.
  const skewGrouped = groupCheckpointsByTurn(
    [
      { runId: "run-1", startedAt: "2026-12-29T16:50:00.000Z" },
      { runId: "run-2", startedAt: "2026-12-29T16:53:00.000Z" },
      { runId: "run-3", startedAt: "2026-12-29T16:53:10.000Z" },
    ],
    [
      { role: "user", content: "Turn 1", createdAt: "2026-12-29T16:50:00.050Z" },
      { role: "user", content: "Turn 2", createdAt: "2026-12-29T16:53:10.050Z" },
    ],
    [
      {
        id: "cp-3",
        runId: "run-3",
        createdAt: "2026-12-29T16:53:12.000Z",
        status: "complete",
        files: [{ path: "textkit/cli.py", restorable: true, changed: true, added: 5, removed: 0 }],
      },
    ],
    2,
  );
  expect(skewGrouped.get(1)?.map((cp) => cp.id)).toEqual(["cp-3"]);
  expect(skewGrouped.get(0)).toBeUndefined();
});

test("renders TurnCheckpointCard with 3 visible files and expand toggle", () => {
  setLocale("en");
  try {
    const checkpoint: CheckpointEntry = {
      id: "cp-many",
      runId: "run-1",
      createdAt: "2026-12-29T10:00:30.000Z",
      status: "complete",
      files: [
        { path: "src/a.ts", restorable: true, changed: true, added: 10, removed: 2 },
        { path: "src/b.ts", restorable: true, changed: true, added: 5, removed: 1 },
        { path: "src/c.ts", restorable: true, changed: true, added: 1, removed: 0 },
        { path: "src/d.ts", restorable: true, changed: true, added: 3, removed: 4 },
      ],
    };
    const markup = renderToStaticMarkup(createElement(TurnCheckpointCard, {
      checkpoint,
      onUndo: () => {},
      onViewChanges: () => {},
    }));
    expect(markup).toContain("Edited 4 files");
    expect(markup).toContain("+19");
    expect(markup).toContain("-7");
    expect(markup).toContain("Undo");
    expect(markup).toContain("View changes");
    expect(markup).toContain("a.ts");
    expect(markup).toContain("c.ts");
    expect(markup).not.toContain("d.ts");
    expect(markup).toContain("Show 1 more files");
  } finally {
    setLocale("zh-CN");
  }
});

test("formats absolute message timestamps without relative text", () => {
  const iso = "2026-12-29T16:34:00";
  const enFormatted = formatMessageTimestamp(iso, "en");
  const zhFormatted = formatMessageTimestamp(iso, "zh-CN");
  expect(enFormatted).toContain("2026");
  expect(enFormatted).toContain("16:34");
  expect(enFormatted).not.toContain("ago");
  expect(zhFormatted).toContain("2026");
  expect(zhFormatted).toContain("16:34");
  expect(formatMessageTimestamp(undefined, "en")).toBe("");
});
