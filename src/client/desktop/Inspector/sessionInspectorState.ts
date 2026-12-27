import { normalizeUiViewState, type PersistedInspectorTabId, type StorageLike } from "../Renderer/uiStateStorage.js";

export type SessionInspectorState = {
  readonly openInspectorTabs: PersistedInspectorTabId[];
  readonly inspectorTab: PersistedInspectorTabId;
  readonly visible: boolean;
};

const KEY = "vibeharness.sessionInspectors.v1";
const EMPTY: SessionInspectorState = { openInspectorTabs: ["session"], inspectorTab: "session", visible: false };

export function readSessionInspectors(storage: StorageLike): Record<string, SessionInspectorState> {
  try {
    const raw: unknown = JSON.parse(storage.getItem(KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([key]) => key.length > 0 && key.length <= 128)
      .map(([key, value]) => {
        const normalized = normalizeUiViewState(value);
        return [key, { openInspectorTabs: [...normalized.openInspectorTabs], inspectorTab: normalized.inspectorTab,
          visible: Boolean(value && typeof value === "object" && "visible" in value && value.visible) }];
      }));
  } catch { return {}; }
}

export function sessionInspectorState(
  states: Record<string, SessionInspectorState>, sessionId: string,
): SessionInspectorState {
  return states[sessionId] ?? EMPTY;
}

export function writeSessionInspectors(storage: StorageLike, states: Record<string, SessionInspectorState>): void {
  try { storage.setItem(KEY, JSON.stringify(states)); } catch { /* Storage is optional. */ }
}

