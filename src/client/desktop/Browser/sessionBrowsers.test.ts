import { expect, test } from "bun:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createSessionBrowsers } = require("./sessionBrowsers.cjs") as {
  createSessionBrowsers(options: Record<string, unknown>): {
    setScope(scope: string): { url: string };
    navigate(url: string): void;
    getState(): { url: string };
    dispose(): void;
  };
};

test("native browser controllers and saved URLs belong to their session", () => {
  const saved: Record<string, string> = {};
  const hidden: string[] = [];
  const active: Record<string, () => boolean> = {};
  const browsers = createSessionBrowsers({
    getInitialUrl: (scope: string) => saved[scope],
    onUrlChange: (scope: string, url: string) => { saved[scope] = url; },
    createController: (options: {
      getInitialUrl(): string; onUrlChange(url: string): void; isActive(): boolean;
    }) => {
      let url = options.getInitialUrl();
      const name = String(Object.keys(active).length);
      active[name] = options.isActive;
      return {
        getState: () => ({ url }),
        navigate: (next: string) => { url = next; options.onUrlChange(next); },
        setBounds: () => { hidden.push(name); },
        applySettingsChange: () => {},
        dispose: () => {},
      };
    },
  });
  browsers.setScope("one");
  browsers.navigate("https://example.com/one");
  expect(browsers.setScope("two").url).toBe("");
  browsers.navigate("https://example.com/two");
  expect(browsers.setScope("one").url).toBe("https://example.com/one");
  expect(saved).toEqual({ one: "https://example.com/one", two: "https://example.com/two" });
  expect(hidden.length).toBe(2);
  expect(Object.values(active).filter((isActive) => isActive())).toHaveLength(1);
  browsers.dispose();
});
