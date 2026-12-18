import { useEffect, useMemo, useState } from "react";
import { wallpaperUrl, type WallpaperItem, type WallpaperSettings } from "./wallpaper.js";
import "./appBackground.css";

const FADE_DURATION_MS = 700;

export function AppBackground({ wallpaper }: { wallpaper: WallpaperSettings | null }) {
  const items = wallpaper?.items ?? [];
  const selected = items.find((item) => item.fileName === wallpaper?.active) ?? items[0] ?? null;
  const pool = useMemo(
    () => (selected ? items.filter((item) => item.kind === selected.kind) : []),
    [items, selected?.kind],
  );
  const activeIndex = pool.findIndex((item) => item.fileName === wallpaper?.active);
  const [offset, setOffset] = useState(0);
  const [current, setCurrent] = useState<WallpaperItem | null>(null);
  const [previous, setPrevious] = useState<WallpaperItem | null>(null);
  const visible = wallpaper?.enabled === true && items.length > 0;
  const carouselEnabled = visible
    && wallpaper?.carousel.enabled === true
    && pool.length > 1;
  const item = visible && pool.length > 0
    ? pool[((Math.max(0, activeIndex) + offset) % pool.length)]
    : null;

  useEffect(() => {
    setOffset(0);
  }, [wallpaper?.active, pool.length]);

  useEffect(() => {
    if (!carouselEnabled) return;
    const interval = Math.max(5, wallpaper?.carousel.intervalSec ?? 60) * 1000;
    const timer = window.setInterval(() => setOffset((value) => value + 1), interval);
    return () => window.clearInterval(timer);
  }, [carouselEnabled, wallpaper?.carousel.intervalSec]);

  useEffect(() => {
    if (!item) {
      setPrevious(null);
      setCurrent(null);
      return;
    }
    if (current?.fileName === item.fileName) return;
    setPrevious(current);
    setCurrent(item);
  }, [current, item]);

  useEffect(() => {
    if (!previous) return;
    const timer = window.setTimeout(() => setPrevious(null), FADE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [previous]);

  useEffect(() => {
    const root = document.documentElement;
    if (!wallpaper || !visible) {
      delete root.dataset.wallpaper;
      delete root.dataset.wallpaperVideo;
      for (const property of [
        "--wallpaper-opacity",
        "--wallpaper-ui",
        "--wallpaper-image",
        "--wallpaper-filter",
        "--wallpaper-transform",
        "--wallpaper-dim",
        "--wallpaper-brightness",
      ]) {
        root.style.removeProperty(property);
      }
      return;
    }

    root.dataset.wallpaper = "true";
    root.style.setProperty("--wallpaper-opacity", String(wallpaper.opacity));
    root.style.setProperty("--wallpaper-ui", String(wallpaper.uiOpacity));
    root.style.setProperty(
      "--wallpaper-filter",
      wallpaper.blur > 0 ? `blur(${wallpaper.blur}px)` : "none",
    );
    root.style.setProperty(
      "--wallpaper-transform",
      wallpaper.blur > 0 ? "scale(1.04)" : "none",
    );
    root.style.setProperty(
      "--wallpaper-dim",
      String(wallpaper.brightness < 1 ? 1 - wallpaper.brightness : 0),
    );
    if (wallpaper.brightness > 1) {
      root.style.setProperty("--wallpaper-brightness", String(wallpaper.brightness));
    } else {
      root.style.removeProperty("--wallpaper-brightness");
    }
    return () => {
      delete root.dataset.wallpaper;
      delete root.dataset.wallpaperVideo;
    };
  }, [wallpaper, visible]);

  useEffect(() => {
    const root = document.documentElement;
    if (visible && item?.kind === "image") {
      root.style.setProperty("--wallpaper-image", `url("${wallpaperUrl(item.fileName)}")`);
      delete root.dataset.wallpaperVideo;
      return;
    }
    root.style.removeProperty("--wallpaper-image");
    if (visible && item?.kind === "video") root.dataset.wallpaperVideo = "true";
    else delete root.dataset.wallpaperVideo;
  }, [item, visible]);

  if (!visible) return null;

  const renderItem = (entry: WallpaperItem, state: "in" | "out") => (
    <div key={entry.fileName} className="mc-appbg__layer" data-state={state}>
      {entry.kind === "image" ? (
        <div className="mc-appbg__media">
          <img
            className="mc-appbg__still"
            src={wallpaperUrl(entry.fileName)}
            alt=""
            draggable={false}
          />
          <span className="mc-appbg__dim" />
        </div>
      ) : (
        <video
          className="mc-appbg__clip"
          src={wallpaperUrl(entry.fileName)}
          autoPlay
          loop
          muted={!wallpaper.videoSound}
          playsInline
        />
      )}
    </div>
  );

  return (
    <div className="mc-appbg" aria-hidden="true">
      {previous ? renderItem(previous, "out") : null}
      {current ? renderItem(current, "in") : null}
    </div>
  );
}
