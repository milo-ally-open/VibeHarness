export interface RendererStateBridge {
  getSync(): Record<string, string>;
  set(key: string, value: string): void;
  remove(key: string): void;
  clear(): void;
  flushSync(): boolean;
}

const INSTALLED_MARKER = "__vibeharnessPersistentStorageInstalled";

/**
 * Hydrates origin-scoped `localStorage` from the Electron main-process store
 * before React modules read preferences, and mirrors all mutations back to
 * `desktop-state.json` so ephemeral local ports never reset user state.
 */
export function installPersistentRendererStorage(options?: {
  readonly storage?: Storage;
  readonly bridge?: RendererStateBridge;
  readonly targetWindow?: Window;
}): boolean {
  const targetWindow = options?.targetWindow ?? (typeof window !== "undefined" ? window : undefined);
  const storage = options?.storage ?? (() => {
    try {
      return typeof localStorage !== "undefined" ? localStorage : undefined;
    } catch {
      return undefined;
    }
  })();
  const bridge = options?.bridge ?? (targetWindow as (Window & {
    vibeHarness?: { rendererState?: RendererStateBridge };
  }) | undefined)?.vibeHarness?.rendererState;

  if (!storage || !bridge) return false;
  const host = (targetWindow ?? globalThis) as Record<string, unknown>;
  if (host[INSTALLED_MARKER]) return false;
  host[INSTALLED_MARKER] = true;

  try {
    const persisted = bridge.getSync();
    if (persisted && typeof persisted === "object" && !Array.isArray(persisted)) {
      for (const [key, value] of Object.entries(persisted)) {
        if (typeof key === "string" && typeof value === "string" && storage.getItem(key) === null) {
          storage.setItem(key, value);
        }
      }
      // Also mirror any keys that already existed before hydration so both stay aligned.
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key) continue;
        const currentValue = storage.getItem(key);
        if (typeof currentValue === "string" && persisted[key] !== currentValue) {
          bridge.set(key, currentValue);
        }
      }
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }

  const prototype = Object.getPrototypeOf(storage) as Storage | null;
  if (prototype && typeof prototype.setItem === "function") {
    const nativeSetItem = prototype.setItem;
    const nativeRemoveItem = prototype.removeItem;
    const nativeClear = prototype.clear;

    prototype.setItem = function setItem(this: Storage, key: string, value: string): void {
      const normalizedValue = String(value);
      nativeSetItem.call(this, key, normalizedValue);
      if (this === storage) {
        try {
          bridge.set(String(key), normalizedValue);
        } catch {
          // Ignore bridge errors.
        }
      }
    };

    prototype.removeItem = function removeItem(this: Storage, key: string): void {
      nativeRemoveItem.call(this, key);
      if (this === storage) {
        try {
          bridge.remove(String(key));
        } catch {
          // Ignore bridge errors.
        }
      }
    };

    prototype.clear = function clear(this: Storage): void {
      nativeClear.call(this);
      if (this === storage) {
        try {
          bridge.clear();
        } catch {
          // Ignore bridge errors.
        }
      }
    };
  }

  if (targetWindow && typeof targetWindow.addEventListener === "function") {
    const flush = () => {
      try {
        bridge.flushSync();
      } catch {
        // Ignore bridge flush errors on teardown.
      }
    };
    targetWindow.addEventListener("pagehide", flush);
    targetWindow.addEventListener("beforeunload", flush);
  }

  return true;
}

installPersistentRendererStorage();
