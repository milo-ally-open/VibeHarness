import { expect, test } from "bun:test";
import { displayBrowserAddress, normalizeBrowserAddress } from "./browserAddress.js";

test("normalizes explicit URLs, domains, localhost, and search queries safely", () => {
  expect(normalizeBrowserAddress("")).toBe("");
  expect(normalizeBrowserAddress("https://example.com/docs")).toBe("https://example.com/docs");
  expect(normalizeBrowserAddress("http://localhost:3000")).toBe("http://localhost:3000");
  expect(normalizeBrowserAddress("localhost:5173/app")).toBe("http://localhost:5173/app");
  expect(normalizeBrowserAddress("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
  expect(normalizeBrowserAddress("github.com/milo-ally-open/VibeHarness")).toBe(
    "https://github.com/milo-ally-open/VibeHarness",
  );
  expect(normalizeBrowserAddress("react 19 docs")).toBe(
    "https://www.google.com/search?q=react%2019%20docs",
  );
  expect(normalizeBrowserAddress("javascript:alert(1)")).toBe("");
});

test("displays Chinese search terms without decoding URL delimiters or invalid bytes", () => {
  const url = "https://www.bing.com/search?q=%E5%8E%9F%E7%A5%9E%207.3%26test";
  expect(displayBrowserAddress(url)).toBe("https://www.bing.com/search?q=原神%207.3%26test");
  expect(displayBrowserAddress("https://example.com/%E2%80%AE/%FF")).toBe("https://example.com/%E2%80%AE/%FF");
  const search = normalizeBrowserAddress("原神 7.3 剧情", "bing");
  expect(new URL(search).searchParams.get("q")).toBe("原神 7.3 剧情");
});
