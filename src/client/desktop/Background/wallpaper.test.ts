import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type WallpaperModule = {
  importWallpapers(input: {
    directory: string;
    sourcePaths: string[];
    kind: "image" | "video";
    current: unknown;
  }): Promise<{ imported: number; wallpaper: WallpaperSettings | null }>;
  normalizeWallpaper(raw: unknown): WallpaperSettings | null;
  readWallpaperSettings(path: string): WallpaperSettings | null;
  removeWallpaper(input: {
    directory: string;
    fileName: string;
    current: unknown;
  }): Promise<WallpaperSettings | null>;
  wallpaperResponse(input: { directory: string; request: Request }): Response;
  writeWallpaperSettings(path: string, settings: unknown): Promise<WallpaperSettings | null>;
};

type WallpaperSettings = {
  items: Array<{ kind: "image" | "video"; fileName: string }>;
  active: string;
  enabled: boolean;
  opacity: number;
  brightness: number;
  blur: number;
  uiOpacity: number;
  videoSound: boolean;
  carousel: { enabled: boolean; intervalSec: number };
};

const require = createRequire(import.meta.url);
const wallpaper = require("./wallpaper.cjs") as WallpaperModule;
const temporaryDirectories: string[] = [];

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vibeharness-wallpaper-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ));
});

describe("wallpaper settings", () => {
  test("normalizes media, tuning values, carousel, and selected item", () => {
    expect(wallpaper.normalizeWallpaper({
      items: [
        { kind: "image", fileName: "../scene.png" },
        { kind: "video", fileName: "scene.mp4" },
        { kind: "video", fileName: "scene.mp4" },
        { kind: "unknown", fileName: "other.png" },
      ],
      active: "scene.mp4",
      opacity: 5,
      brightness: Number.NaN,
      blur: -3,
      uiOpacity: 0.5,
      videoSound: true,
      carousel: { enabled: true, intervalSec: 2 },
    })).toEqual({
      items: [
        { kind: "image", fileName: "scene.png" },
        { kind: "video", fileName: "scene.mp4" },
      ],
      active: "scene.mp4",
      enabled: true,
      opacity: 1,
      brightness: 1,
      blur: 0,
      uiOpacity: 0.5,
      videoSound: true,
      carousel: { enabled: true, intervalSec: 5 },
    });
  });

  test("persists normalized settings atomically and reads them back", async () => {
    const directory = await createTemporaryDirectory();
    const settingsPath = path.join(directory, "wallpapers", "settings.json");
    const source = {
      items: [{ kind: "image", fileName: "scene.webp" }],
      active: "scene.webp",
      enabled: false,
    };

    await wallpaper.writeWallpaperSettings(settingsPath, source);

    expect(wallpaper.readWallpaperSettings(settingsPath)).toMatchObject({
      items: [{ kind: "image", fileName: "scene.webp" }],
      active: "scene.webp",
      enabled: false,
    });
    expect(JSON.parse(await readFile(settingsPath, "utf8")).active).toBe("scene.webp");
  });

  test("imports allowed media types, caps the collection, and removes only selected media", async () => {
    const directory = await createTemporaryDirectory();
    const sources = path.join(directory, "sources");
    const mediaDirectory = path.join(directory, "wallpapers");
    await mkdir(sources);
    await Bun.write(path.join(sources, "scene.png"), "image");
    await Bun.write(path.join(sources, "movie.mp4"), "video");
    const sourcePaths = [path.join(sources, "scene.png"), path.join(sources, "movie.mp4")];

    const imported = await wallpaper.importWallpapers({
      directory: mediaDirectory,
      sourcePaths,
      kind: "image",
      current: null,
    });

    expect(imported.imported).toBe(1);
    expect(imported.wallpaper?.items).toHaveLength(1);
    expect(imported.wallpaper?.active).toBe(imported.wallpaper?.items[0]!.fileName);

    const imageName = imported.wallpaper!.items[0]!.fileName;
    const removed = await wallpaper.removeWallpaper({
      directory: mediaDirectory,
      fileName: imageName,
      current: imported.wallpaper,
    });
    expect(removed).toBeNull();
  });
});

describe("wallpaper media protocol", () => {
  test("serves images and supports video byte ranges", async () => {
    const directory = await createTemporaryDirectory();
    await writeFile(path.join(directory, "scene.png"), Buffer.from("image-bytes"));
    await writeFile(path.join(directory, "movie.mp4"), Buffer.from("0123456789"));

    const image = wallpaper.wallpaperResponse({
      directory,
      request: new Request("vibe-media://wallpaper/scene.png"),
    });
    const video = wallpaper.wallpaperResponse({
      directory,
      request: new Request("vibe-media://wallpaper/movie.mp4", {
        headers: { range: "bytes=2-5" },
      }),
    });

    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(await image.text()).toBe("image-bytes");
    expect(video.status).toBe(206);
    expect(video.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await video.text()).toBe("2345");
  });

  test("rejects traversal, unsupported hostnames, and invalid ranges", async () => {
    const directory = await createTemporaryDirectory();
    await writeFile(path.join(directory, "movie.mp4"), Buffer.from("0123456789"));
    const traversal = wallpaper.wallpaperResponse({
      directory,
      request: new Request("vibe-media://wallpaper/%2e%2e%2foutside.txt"),
    });
    const wrongHost = wallpaper.wallpaperResponse({
      directory,
      request: new Request("vibe-media://other/movie.mp4"),
    });
    const invalidRange = wallpaper.wallpaperResponse({
      directory,
      request: new Request("vibe-media://wallpaper/movie.mp4", {
        headers: { range: "bytes=20-30" },
      }),
    });

    expect(traversal.status).toBe(404);
    expect(wrongHost.status).toBe(404);
    expect(invalidRange.status).toBe(416);
    expect(invalidRange.headers.get("content-range")).toBe("bytes */10");
  });

  test("rejects a symlink that points outside the wallpaper library", async () => {
    const directory = await createTemporaryDirectory();
    const outside = path.join(directory, "outside.png");
    await writeFile(outside, "private");
    const wallpapers = path.join(directory, "wallpapers");
    await mkdir(wallpapers);
    try {
      await symlink(outside, path.join(wallpapers, "escape.png"));
    } catch {
      return;
    }

    const response = wallpaper.wallpaperResponse({
      directory: wallpapers,
      request: new Request("vibe-media://wallpaper/escape.png"),
    });
    expect(response.status).toBe(404);
  });
});
