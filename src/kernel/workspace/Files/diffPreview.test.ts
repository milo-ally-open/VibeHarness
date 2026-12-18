import { expect, it } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { previewToolDiff } from "./diffPreview.js";

it("previews write and edit using the actual text shaping and matcher", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-diff-preview-"));
  const file = join(workspace, "notes.txt");
  try {
    await writeFile(file, "before\r\nafter\r\n", "utf8");
    const edit = await previewToolDiff(workspace, "edit", {
      path: "notes.txt",
      oldText: "before",
      newText: "updated",
    });
    expect(edit).toContain("- before");
    expect(edit).toContain("+ updated");
    expect(await readFile(file, "utf8")).toBe("before\r\nafter\r\n");

    const write = await previewToolDiff(workspace, "write", {
      path: "notes.txt",
      content: "replacement\n",
    });
    expect(write).toContain("- before");
    expect(write).toContain("+ replacement");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it("previews multi-file patches and rejects paths outside the workspace", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-diff-patch-"));
  try {
    await mkdir(join(workspace, "nested"));
    await writeFile(join(workspace, "nested", "file.txt"), "old\n", "utf8");
    const preview = await previewToolDiff(workspace, "patch", {
      patch: [
        "*** Begin Patch",
        "*** Update File: nested/file.txt",
        "@@",
        "-old",
        "+new",
        "*** Add File: added.txt",
        "+created",
        "*** End Patch",
      ].join("\n"),
    });
    expect(preview).toContain("- old");
    expect(preview).toContain("+ new");
    expect(preview).toContain("+ created");

    const outside = await previewToolDiff(workspace, "write", {
      path: "../outside.txt",
      content: "secret",
    });
    expect(outside).toBeUndefined();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it("does not read through a symlink that escapes the workspace", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-diff-link-"));
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-diff-outside-"));
  try {
    await writeFile(join(outside, "secret.txt"), "secret content", "utf8");
    await symlink(join(outside, "secret.txt"), join(workspace, "link.txt"));
    const preview = await previewToolDiff(workspace, "edit", {
      path: "link.txt",
      oldText: "secret",
      newText: "changed",
    });
    expect(preview).toBeUndefined();
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

it("folds distant context around a small edit in a long file", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-diff-long-file-"));
  try {
    const before = Array.from({ length: 2_000 }, (_, index) => `line ${index}`).join("\n") + "\n";
    const after = before.replace("line 1000", "updated 1000");
    await writeFile(join(workspace, "long.txt"), before, "utf8");

    const preview = await previewToolDiff(workspace, "write", {
      path: "long.txt",
      content: after,
    });

    expect(preview).toContain("… 997 unchanged lines …");
    expect(preview).toContain("  line 999");
    expect(preview).toContain("- line 1000");
    expect(preview).toContain("+ updated 1000");
    expect(preview).toContain("  line 1001");
    expect(preview).not.toContain("line 20\n");
    expect(preview!.split("\n").length).toBeLessThanOrEqual(14);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it("summarizes a very large rewrite instead of building a quadratic diff table", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-diff-large-rewrite-"));
  try {
    const before = Array.from({ length: 2_100 }, (_, index) => `before ${index}`).join("\n");
    const after = Array.from({ length: 2_100 }, (_, index) => `after ${index}`).join("\n");
    await writeFile(join(workspace, "rewrite.txt"), before, "utf8");

    const preview = await previewToolDiff(workspace, "write", {
      path: "rewrite.txt",
      content: after,
    });

    expect(preview).toContain("diff omitted: 2100 lines removed, 2100 lines added");
    expect(preview).not.toContain("before 0");
    expect(preview).not.toContain("after 0");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
