export type EditHistory<T> = {
  readonly past: readonly T[];
  readonly present: T | null;
  readonly future: readonly T[];
  readonly saved: T | null;
};

export type HistoryAction<T> =
  | { type: "load"; value: T }
  | { type: "saved"; value: T; submitted?: T }
  | { type: "edit"; update: T | null | ((current: T | null) => T | null) }
  | { type: "undo" | "redo" };

export function workflowHistory<T>(state: EditHistory<T>, action: HistoryAction<T>): EditHistory<T> {
  if (action.type === "load") {
    return { past: [], present: action.value, future: [], saved: action.value };
  }
  if (action.type === "saved") {
    // A save response may arrive after the user has made another edit.
    const present = action.submitted === undefined || state.present === action.submitted
      ? action.value : state.present;
    return { ...state, present, saved: action.value };
  }
  if (action.type === "edit") {
    const next = typeof action.update === "function"
      ? (action.update as (current: T | null) => T | null)(state.present) : action.update;
    if (next === state.present || next === null) return state;
    return { ...state, present: next, past: state.present ? [...state.past.slice(-99), state.present] : state.past, future: [] };
  }
  if (action.type === "undo") {
    const previous = state.past.at(-1);
    if (previous === undefined || state.present === null) return state;
    return { ...state, present: previous, past: state.past.slice(0, -1), future: [state.present, ...state.future] };
  }
  const next = state.future[0];
  if (next === undefined || state.present === null) return state;
  return { ...state, present: next, past: [...state.past, state.present], future: state.future.slice(1) };
}
