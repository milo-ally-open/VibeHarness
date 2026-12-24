import { expect, test } from "bun:test";
import { workflowHistory, type EditHistory } from "./workflowHistory.js";

const initial: EditHistory<{ name: string }> = { past: [], present: null, future: [], saved: null };

test("workflow edits undo, redo, branch and retain the saved baseline", () => {
  let state = workflowHistory(initial, { type: "load", value: { name: "initial" } });
  state = workflowHistory(state, { type: "edit", update: (current) => ({ name: current!.name + " edit" }) });
  state = workflowHistory(state, { type: "undo" });
  expect(state.present).toEqual(state.saved);
  state = workflowHistory(state, { type: "redo" });
  expect(state.present?.name).toBe("initial edit");
  state = workflowHistory(state, { type: "saved", value: state.present! });
  state = workflowHistory(state, { type: "undo" });
  expect(state.present).not.toEqual(state.saved);
  state = workflowHistory(state, { type: "edit", update: { name: "branch" } });
  expect(state.future).toHaveLength(0);
  expect(workflowHistory(state, { type: "redo" })).toBe(state);
});

test("loading a different workflow clears history and empty operations are harmless", () => {
  let state = workflowHistory(initial, { type: "load", value: { name: "first" } });
  state = workflowHistory(state, { type: "edit", update: { name: "changed" } });
  state = workflowHistory(state, { type: "load", value: { name: "second" } });
  expect(state.past).toHaveLength(0);
  expect(workflowHistory(state, { type: "undo" })).toBe(state);
  expect(workflowHistory(state, { type: "edit", update: null })).toBe(state);
});

test("a delayed save preserves edits made after submission", () => {
  let state = workflowHistory(initial, { type: "load", value: { name: "initial" } });
  state = workflowHistory(state, { type: "edit", update: { name: "submitted" } });
  const submitted = state.present!;
  state = workflowHistory(state, { type: "edit", update: { name: "newer edit" } });
  state = workflowHistory(state, { type: "saved", submitted, value: { name: "submitted" } });
  expect(state.present?.name).toBe("newer edit");
  expect(state.saved?.name).toBe("submitted");
  expect(workflowHistory(state, { type: "undo" }).present?.name).toBe("submitted");
});
