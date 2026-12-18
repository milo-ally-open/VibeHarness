export type WallpaperKind = "image" | "video";

export type WallpaperItem = {
  kind: WallpaperKind;
  fileName: string;
};

export type WallpaperSettings = {
  items: WallpaperItem[];
  active: string;
  enabled: boolean;
  opacity: number;
  brightness: number;
  blur: number;
  uiOpacity: number;
  videoSound: boolean;
  carousel: {
    enabled: boolean;
    intervalSec: number;
  };
};

export function wallpaperUrl(fileName: string): string {
  return `vibe-media://wallpaper/${encodeURIComponent(fileName)}`;
}
