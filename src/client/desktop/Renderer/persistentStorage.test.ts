import { describe, expect, test } from "bun:test";
import { installPersistentRendererStorage, type RendererStateBridge } from "./persistentStorage.js";

function createFakeStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  const proto = {
    getItem(this: unknown, key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(this: unknown, key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(this: unknown, key: string): void {
      map.delete(key);
    },
    clear(this: unknown): void {
      map.clear();
    },
    key(this: unknown, index: number): string | null {
      return [...map.keys()][index] ?? null;
    },
  };
  const storage = Object.create(proto) as Storage;
  Object.defineProperty(storage, "length", {
    get: () => map.size,
  });
  return { storage, map };
}

describe("persistentStorage", () => {
  test("hydrates empty localStorage from bridge and mirrors writes across restarts", () => {
    const disk: Record<string, string> = {
      "vibeharness.model": "openai/gpt-5.4",
      "vibeharness.uiState": "{\"inspectorTab\":\"browser\"}",
    };
    let flushed = 0;
    const listeners = new Map<string, () => void>();

    const bridge: RendererStateBridge = {
      getSync: () => ({ ...disk }),
      set: (key, value) => { disk[key] = value; },
      remove: (key) => { delete disk[key]; },
      clear: () => {
        for (const key of Object.keys(disk)) delete disk[key];
      },
      flushSync: () => {
        flushed += 1;
        return true;
      },
    };

    const { storage } = createFakeStorage();
    const fakeWindow = {
      addEventListener: (name: string, listener: () => void) => {
        listeners.set(name, listener);
      },
    } as unknown as Window;

    expect(installPersistentRendererStorage({ storage, bridge, targetWindow: fakeWindow })).toBe(true);
    expect(storage.getItem("vibeharness.model")).toBe("openai/gpt-5.4");
    expect(storage.getItem("vibeharness.uiState")).toBe("{\"inspectorTab\":\"browser\"}");

    storage.setItem("vibeharness.model", "deepseek/deepseek-chat");
    expect(disk["vibeharness.model"]).toBe("deepseek/deepseek-chat");

    storage.removeItem("vibeharness.uiState");
    expect(disk["vibeharness.uiState"]).toBeUndefined();

    listeners.get("beforeunload")?.();
    expect(flushed).toBe(1);

    // Simulate second launch on a brand new ephemeral port with empty localStorage.
    const { storage: restartedStorage } = createFakeStorage();
    const secondWindow = { addEventListener: () => {} } as unknown as Window;
    expect(installPersistentRendererStorage({
      storage: restartedStorage,
      bridge,
      targetWindow: secondWindow,
    })).toBe(true);
    expect(restartedStorage.getItem("vibeharness.model")).toBe("deepseek/deepseek-chat");
    expect(restartedStorage.getItem("vibeharness.uiState")).toBeNull();
  });
});
