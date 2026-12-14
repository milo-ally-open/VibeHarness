import { expect, test } from "bun:test";
import { splitMarkdownBlocks, splitStreamingMarkdown } from "./streamingMarkdown.js";

test("keeps an incomplete paragraph in the live tail", () => {
  expect(splitStreamingMarkdown("Stable paragraph.\n\nNew answer"))
    .toEqual({ stable: "Stable paragraph.\n\n", tail: "New answer" });
});

test("does not split a list or quote at an empty line", () => {
  const text = "Intro\n\n- first\n\n- second\n\n> quoted";
  expect(splitStreamingMarkdown(text)).toEqual({ stable: "", tail: text });
  expect(splitMarkdownBlocks("- first\n\n- second\n\n> quoted"))
    .toEqual(["- first\n\n- second\n\n> quoted"]);
});

test("keeps an unfinished fenced code block as escaped raw content", () => {
  expect(splitStreamingMarkdown("Before\n\n```ts\nconst value = <tag>"))
    .toEqual({
      stable: "Before\n\n",
      tail: "",
      openFence: { lang: "ts", body: "const value = <tag>" },
    });
});

test("makes a closed fenced code block a stable block", () => {
  const text = "```ts\nconst value = 1;\n```\n\nNext";
  const parts = splitStreamingMarkdown(text);
  expect(parts).toEqual({ stable: "```ts\nconst value = 1;\n```\n\n", tail: "Next" });
  expect(splitMarkdownBlocks(parts.stable)).toEqual(["```ts\nconst value = 1;\n```\n"]);
});

test("keeps global link and footnote definitions together", () => {
  expect(splitMarkdownBlocks("[guide]: https://example.com\n\nSee [guide]."))
    .toEqual(["[guide]: https://example.com\n\nSee [guide]."]);
  expect(splitMarkdownBlocks("[^note]: footnote\n\nText[^note]"))
    .toEqual(["[^note]: footnote\n\nText[^note]"]);
});
