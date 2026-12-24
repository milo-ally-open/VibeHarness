import { expect, test } from "bun:test";
import {
  INITIAL_INPUT_HISTORY_STATE,
  appendInputHistory,
  collectUserInputHistory,
  isCaretOnFirstLine,
  isCaretOnLastLine,
  stepInputHistory,
} from "./inputHistory.js";

test("collects user history without hidden notes or consecutive duplicates", () => {
  const history = collectUserInputHistory([
    { role: "user", content: "first prompt" },
    { role: "assistant", content: "reply" },
    { role: "user", content: "hidden note", metadata: { hidden: true } },
    { role: "user", content: "  first prompt  " },
    { role: "user", content: "second prompt" },
  ], ["second prompt", "third prompt"]);

  expect(history).toEqual(["first prompt", "second prompt", "third prompt"]);
  expect(appendInputHistory(["a", "b"], "c", 2)).toEqual(["b", "c"]);
});

test("navigates up and down through history and restores unsent draft", () => {
  const history = ["first", "second"];
  const step1 = stepInputHistory({
    direction: "up",
    history,
    state: INITIAL_INPUT_HISTORY_STATE,
    draft: "wip text",
    selectionStart: 8,
    selectionEnd: 8,
  });
  expect(step1).toEqual({
    handled: true,
    nextText: "second",
    nextState: { index: 1, savedDraft: "wip text" },
    nextCaret: 6,
  });

  const step2 = stepInputHistory({
    direction: "up",
    history,
    state: step1.nextState,
    draft: step1.nextText,
    selectionStart: 6,
    selectionEnd: 6,
  });
  expect(step2).toEqual({
    handled: true,
    nextText: "first",
    nextState: { index: 0, savedDraft: "wip text" },
    nextCaret: 5,
  });

  const step3 = stepInputHistory({
    direction: "down",
    history,
    state: step2.nextState,
    draft: step2.nextText,
    selectionStart: 5,
    selectionEnd: 5,
  });
  expect(step3.nextText).toBe("second");

  const step4 = stepInputHistory({
    direction: "down",
    history,
    state: step3.nextState,
    draft: step3.nextText,
    selectionStart: 6,
    selectionEnd: 6,
  });
  expect(step4).toEqual({
    handled: true,
    nextText: "wip text",
    nextState: INITIAL_INPUT_HISTORY_STATE,
    nextCaret: 8,
  });
});

test("respects multiline caret position before stepping history", () => {
  expect(isCaretOnFirstLine("line1\nline2", 3, 3)).toBe(true);
  expect(isCaretOnFirstLine("line1\nline2", 7, 7)).toBe(false);
  expect(isCaretOnLastLine("line1\nline2", 7, 7)).toBe(true);
  expect(isCaretOnLastLine("line1\nline2", 3, 3)).toBe(false);

  const ignoredUp = stepInputHistory({
    direction: "up",
    history: ["older"],
    state: INITIAL_INPUT_HISTORY_STATE,
    draft: "line1\nline2",
    selectionStart: 8,
    selectionEnd: 8,
  });
  expect(ignoredUp.handled).toBe(false);

  const ignoredDown = stepInputHistory({
    direction: "down",
    history: ["older"],
    state: { index: 0, savedDraft: "wip" },
    draft: "line1\nline2",
    selectionStart: 2,
    selectionEnd: 2,
  });
  expect(ignoredDown.handled).toBe(false);
});
