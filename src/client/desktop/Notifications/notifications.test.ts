import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_NOTIFICATION_SOUND_SETTINGS,
  getDefaultChimeNotes,
  normalizeNotificationSoundSettingsClient,
  notificationSoundUrl,
  shouldPlayRunCompletionSound,
  type NotificationSoundSettings,
} from "./notificationSound.js";

type SoundStoreModule = {
  DEFAULT_NOTIFICATION_SOUND_SETTINGS: NotificationSoundSettings;
  NOTIFICATION_SOUND_EXTENSIONS: string[];
  importNotificationSound(input: {
    directory: string;
    sourcePath: string;
    current: unknown;
  }): Promise<NotificationSoundSettings>;
  normalizeNotificationSoundSettings(raw: unknown): NotificationSoundSettings;
  notificationSoundFile(directory: string, fileName: string): string;
  notificationSoundResponse(input: { directory: string; request: Request }): Response;
  readNotificationSoundSettings(settingsPath: string): NotificationSoundSettings;
  resetNotificationSound(input: {
    directory: string;
    current: unknown;
  }): Promise<NotificationSoundSettings>;
  writeNotificationSoundSettings(
    settingsPath: string,
    settings: unknown,
  ): Promise<NotificationSoundSettings>;
};

type NativeNotificationModule = {
  shouldShowDesktopNotification(mainWindow: {
    isDestroyed?: () => boolean;
    isMinimized?: () => boolean;
    isVisible?: () => boolean;
    isFocused?: () => boolean;
  } | null | undefined): boolean;
  createNativeNotificationController(input: {
    Notification: {
      new(options: { title?: string; body?: string; icon?: string; silent?: boolean }): {
        show(): void;
        close?(): void;
        once?(event: string, listener: () => void): void;
      };
      isSupported?: () => boolean;
    };
    getMainWindow: () => {
      isDestroyed?: () => boolean;
      isMinimized?: () => boolean;
      isVisible?: () => boolean;
      isFocused?: () => boolean;
    } | null;
    appLogoPath?: string;
    onActivateSession?: (target: { sessionId: string; workspacePath: string }) => void;
  }): {
    show(input: { sessionId: string; workspacePath: string; title?: string; body?: string }): boolean;
    dispose(): void;
  };
};

const require = createRequire(import.meta.url);
const soundStore = require("./notificationSoundStore.cjs") as SoundStoreModule;
const nativeNotify = require("./nativeNotification.cjs") as NativeNotificationModule;

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vibeharness-notify-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("notification sound settings & storage", () => {
  test("normalizes settings, clamps volume, and prevents custom mode without file", () => {
    expect(soundStore.normalizeNotificationSoundSettings(null)).toEqual(
      soundStore.DEFAULT_NOTIFICATION_SOUND_SETTINGS,
    );

    expect(soundStore.normalizeNotificationSoundSettings({
      enabled: true,
      mode: "custom",
      customFileName: null,
      volume: 2.5,
    })).toEqual({
      enabled: true,
      mode: "default",
      customFileName: null,
      customDisplayName: null,
      volume: 1,
    });

    expect(soundStore.normalizeNotificationSoundSettings({
      enabled: false,
      mode: "custom",
      customFileName: "../my-sound.mp3",
      customDisplayName: "my-sound.mp3",
      volume: 0.45,
    })).toEqual({
      enabled: false,
      mode: "custom",
      customFileName: "my-sound.mp3",
      customDisplayName: "my-sound.mp3",
      volume: 0.45,
    });
  });

  test("persists settings atomically and imports wav/mp3 files while cleaning replaced file", async () => {
    const dir = await createTempDir();
    const sources = path.join(dir, "sources");
    const storeDir = path.join(dir, "sounds");
    const settingsPath = path.join(storeDir, "settings.json");
    await mkdir(sources, { recursive: true });

    const wavSource = path.join(sources, "chime.wav");
    const mp3Source = path.join(sources, "bell.mp3");
    const badSource = path.join(sources, "notes.txt");
    await writeFile(wavSource, Buffer.from("RIFFfakewav"));
    await writeFile(mp3Source, Buffer.from("ID3fakemp3"));
    await writeFile(badSource, Buffer.from("plain text"));

    const first = await soundStore.importNotificationSound({
      directory: storeDir,
      sourcePath: wavSource,
      current: soundStore.DEFAULT_NOTIFICATION_SOUND_SETTINGS,
    });
    expect(first.mode).toBe("custom");
    expect(first.customDisplayName).toBe("chime.wav");
    expect(first.customFileName?.endsWith(".wav")).toBe(true);
    const firstFile = path.join(storeDir, first.customFileName!);
    expect(existsSync(firstFile)).toBe(true);

    const second = await soundStore.importNotificationSound({
      directory: storeDir,
      sourcePath: mp3Source,
      current: first,
    });
    expect(second.customDisplayName).toBe("bell.mp3");
    expect(second.customFileName?.endsWith(".mp3")).toBe(true);
    expect(existsSync(firstFile)).toBe(false);
    expect(existsSync(path.join(storeDir, second.customFileName!))).toBe(true);

    await soundStore.writeNotificationSoundSettings(settingsPath, second);
    expect(soundStore.readNotificationSoundSettings(settingsPath)).toEqual(second);

    await expect(soundStore.importNotificationSound({
      directory: storeDir,
      sourcePath: badSource,
      current: second,
    })).rejects.toThrow("Unsupported audio format");

    const reset = await soundStore.resetNotificationSound({
      directory: storeDir,
      current: second,
    });
    expect(reset.mode).toBe("default");
    expect(reset.customFileName).toBeNull();
    expect(existsSync(path.join(storeDir, second.customFileName!))).toBe(false);
  });

  test("serves audio files over vibe-media://notification-sound with MIME and byte range support", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "bell.mp3"), Buffer.from("0123456789"));
    await writeFile(path.join(dir, "chime.wav"), Buffer.from("RIFF"));

    const wavRes = soundStore.notificationSoundResponse({
      directory: dir,
      request: new Request("vibe-media://notification-sound/chime.wav"),
    });
    expect(wavRes.status).toBe(200);
    expect(wavRes.headers.get("content-type")).toBe("audio/wav");

    const mp3Range = soundStore.notificationSoundResponse({
      directory: dir,
      request: new Request("vibe-media://notification-sound/bell.mp3", {
        headers: { range: "bytes=3-6" },
      }),
    });
    expect(mp3Range.status).toBe(206);
    expect(mp3Range.headers.get("content-type")).toBe("audio/mpeg");
    expect(mp3Range.headers.get("content-range")).toBe("bytes 3-6/10");
    expect(await mp3Range.text()).toBe("3456");

    const wrongHost = soundStore.notificationSoundResponse({
      directory: dir,
      request: new Request("vibe-media://wallpaper/chime.wav"),
    });
    expect(wrongHost.status).toBe(404);
  });
});

describe("native Windows/OS notification controller & client audio helpers", () => {
  test("notifies only when main window is unfocused, minimized, or hidden", () => {
    expect(nativeNotify.shouldShowDesktopNotification(null)).toBe(false);
    expect(nativeNotify.shouldShowDesktopNotification({
      isDestroyed: () => true,
      isFocused: () => false,
    })).toBe(false);
    expect(nativeNotify.shouldShowDesktopNotification({
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      isFocused: () => true,
    })).toBe(false);
    expect(nativeNotify.shouldShowDesktopNotification({
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      isFocused: () => false,
    })).toBe(true);
    expect(nativeNotify.shouldShowDesktopNotification({
      isDestroyed: () => false,
      isMinimized: () => true,
      isVisible: () => true,
      isFocused: () => true,
    })).toBe(true);
    expect(nativeNotify.shouldShowDesktopNotification({
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => false,
      isFocused: () => true,
    })).toBe(true);
  });

  test("shows silent OS Notification when backgrounded and activates session on click", async () => {
    const dir = await createTempDir();
    const logoPath = path.join(dir, "logo.png");
    await writeFile(logoPath, Buffer.from("fake-png"));

    let focused = true;
    const activated: Array<{ sessionId: string; workspacePath: string }> = [];
    const created: Array<{
      options: { title?: string; body?: string; icon?: string; silent?: boolean };
      listeners: Map<string, () => void>;
      shown: boolean;
      closed: boolean;
    }> = [];

    class FakeNotification {
      static isSupported() {
        return true;
      }
      listeners = new Map<string, () => void>();
      shown = false;
      closed = false;
      constructor(public options: { title?: string; body?: string; icon?: string; silent?: boolean }) {
        created.push(this);
      }
      once(event: string, listener: () => void) {
        this.listeners.set(event, listener);
      }
      show() {
        this.shown = true;
      }
      close() {
        this.closed = true;
      }
    }

    const controller = nativeNotify.createNativeNotificationController({
      Notification: FakeNotification,
      getMainWindow: () => ({
        isDestroyed: () => false,
        isMinimized: () => false,
        isVisible: () => true,
        isFocused: () => focused,
      }),
      appLogoPath: logoPath,
      onActivateSession: (target) => {
        activated.push(target);
      },
    });

    expect(controller.show({
      sessionId: "s-1",
      workspacePath: "E:\\repo",
      title: "VibeHarness",
      body: "Agent completed this turn.",
    })).toBe(false);
    expect(created).toHaveLength(0);

    focused = false;
    expect(controller.show({
      sessionId: "s-2",
      workspacePath: "E:\\repo",
      title: "VibeHarness",
      body: "Agent completed this turn.",
    })).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]!.shown).toBe(true);
    expect(created[0]!.options).toEqual({
      title: "VibeHarness",
      body: "Agent completed this turn.",
      icon: logoPath,
      silent: true,
    });

    created[0]!.listeners.get("click")?.();
    expect(activated).toEqual([{ sessionId: "s-2", workspacePath: "E:\\repo" }]);

    expect(controller.show({
      sessionId: "s-3",
      workspacePath: "E:\\repo",
      title: "VibeHarness",
      body: "Agent run failed.",
    })).toBe(true);
    expect(created).toHaveLength(2);
    controller.dispose();
    expect(created[1]!.closed).toBe(true);
  });

  test("builds encoded sound URLs and multi-note chime schedules without system ding", () => {
    expect(notificationSoundUrl("sound file.mp3")).toBe(
      "vibe-media://notification-sound/sound%20file.mp3",
    );
    expect(normalizeNotificationSoundSettingsClient(undefined)).toEqual(
      DEFAULT_NOTIFICATION_SOUND_SETTINGS,
    );
    expect(getDefaultChimeNotes("completed").length).toBeGreaterThanOrEqual(3);
    expect(getDefaultChimeNotes("failed").length).toBe(2);
  });

  test("suppresses run-completion audio in foreground and plays only when backgrounded", () => {
    expect(shouldPlayRunCompletionSound({
      hasDesktopBridge: true,
      desktopNotificationShown: false,
    })).toBe(false);
    expect(shouldPlayRunCompletionSound({
      hasDesktopBridge: true,
      desktopNotificationShown: true,
    })).toBe(true);
    expect(shouldPlayRunCompletionSound({
      hasDesktopBridge: false,
      visibilityState: "visible",
      hasFocus: true,
    })).toBe(false);
    expect(shouldPlayRunCompletionSound({
      hasDesktopBridge: false,
      visibilityState: "visible",
      hasFocus: false,
    })).toBe(true);
    expect(shouldPlayRunCompletionSound({
      hasDesktopBridge: false,
      visibilityState: "hidden",
      hasFocus: true,
    })).toBe(true);
  });
});
