import { expect, test } from "bun:test";
import { readSessionInspectors, sessionInspectorState, writeSessionInspectors } from "./sessionInspectorState.js";

test("inspector tabs and visibility restore independently per session", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  writeSessionInspectors(storage, {
    one: { openInspectorTabs: ["session", "browser"], inspectorTab: "browser", visible: true },
    two: { openInspectorTabs: ["workspace", "terminal"], inspectorTab: "terminal", visible: false },
  });
  const restored = readSessionInspectors(storage);
  expect(sessionInspectorState(restored, "one").inspectorTab).toBe("browser");
  expect(sessionInspectorState(restored, "two").openInspectorTabs).toEqual(["workspace", "terminal"]);
  expect(sessionInspectorState(restored, "missing").visible).toBe(false);
});
