import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { randomPhraseIndex, WorkingIndicator } from "./workingIndicator.js";

test("shows an active, localized message without an idle Agent label", () => {
  const markup = renderToStaticMarkup(<WorkingIndicator />);
  expect(markup).toContain("mc-working-indicator__sr");
  expect(markup).toContain("mc-working-indicator__glyph");
  expect(markup).not.toContain("Agent is working");
});

test("random phrase selection excludes the previous phrase", () => {
  for (let previous = 0; previous < 20; previous += 1) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const next = randomPhraseIndex(20, previous);
      expect(next).toBeGreaterThanOrEqual(0);
      expect(next).toBeLessThan(20);
      expect(next).not.toBe(previous);
    }
  }
  expect(randomPhraseIndex(1, 0)).toBe(0);
});
