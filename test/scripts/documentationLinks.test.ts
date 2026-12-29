import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  brokenDocumentationLinks, isProjectDocumentation, localDocumentationLinks, projectDocumentationFiles,
} from "../../scripts/check/documentationLinks.js";

test("documentation links ignore examples, anchors and external URLs", () => {
  const content = [
    "[guide](docs/guide.md#intro) ![logo](<assets/my logo.png>)",
    '<img src="assets/logo.png"><a href="README.md">Home</a>',
    "[remote](https://example.com) [anchor](#intro)",
    "`[example](missing-inline.md)`",
    "```md", "[example](missing-block.md)", "```",
  ].join("\n");
  expect(localDocumentationLinks(content)).toEqual([
    "docs/guide.md#intro", "assets/my logo.png", "assets/logo.png", "README.md",
  ]);
  expect(isProjectDocumentation("resources/marketplace/skills/example/README.md")).toBe(false);
});

test("local links must resolve within the repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-doc-links-"));
  try {
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "README.md"), "[guide](docs/a%20b.md#section) [bad](../outside.md) [missing](absent.md)");
    await writeFile(join(root, "docs", "a b.md"), "[home](/README.md)");
    expect(brokenDocumentationLinks(root, ["README.md", "docs/a b.md"])).toEqual([
      "README.md: ../outside.md", "README.md: absent.md",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project documentation links resolve in the current repository", () => {
  const root = process.cwd();
  const files = projectDocumentationFiles(root);
  expect(files).toContain("README.md");
  expect(brokenDocumentationLinks(root, files)).toEqual([]);
});
