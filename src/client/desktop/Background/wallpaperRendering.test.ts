import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("chat uses the shared wallpaper without a fixed copy inside a mask", () => {
  const chat = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../Renderer/messageList.css", import.meta.url), "utf8");
  const background = readFileSync(new URL("./appBackground.tsx", import.meta.url), "utf8");
  expect(chat).not.toContain('className="mc-stream__bg"');
  expect(styles).not.toContain(".mc-stream__bg");
  expect(styles).toMatch(/\.mc-chatflow:not\(\[data-empty="true"\]\) \.mc-streamwrap\s*\{[^}]*mask-image/s);
  expect(styles).not.toContain("var(--wallpaper-image)");
  expect(background).toContain('className="mc-appbg"');
  expect(background).toContain('className="mc-appbg__still"');
  expect(background).toContain('className="mc-appbg__clip"');
});
