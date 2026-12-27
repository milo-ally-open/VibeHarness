import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  definePlugin,
  ModelProviderToken,
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
  type ModelProvider,
} from "@vibeharness/sdk";
import { estimateTextTokens } from "../../context/Window/tokenBudget.js";
import { learningRootFor, writeLearnedSkill } from "../../context/Learning/store.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { read } from "./readTool.js";
import {
  BrowserHostToken,
  unavailableBrowserHost,
  type BrowserHostClient,
} from "../../platform/browserHost.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startReadRuntime(options: {
  readonly vision?: boolean;
  readonly browserHost?: BrowserHostClient;
  readonly homeDirectory?: string;
  readonly builtinSkillsDirectory?: string;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-tool-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(workspaceRoot, "agent-source");
  await mkdir(protectedRoot, { recursive: true });
  const model = {
    id: "test-model",
    displayName: "Test model",
    provider: "deepseek",
    vision: options.vision ?? false,
  };
  const provider: ModelProvider = {
    id: "read-tool-test-model",
    async listModels() { return [model]; },
    async resolveModel(modelId) {
      if (modelId !== model.id) throw new Error("Unknown model.");
      return model;
    },
    async *generate() { yield { type: "done" }; },
  };
  const runtime = await createRuntime({
    plugins: [
      { plugin: definePlugin({
        name: "read-tool-test.model",
        version: "1",
        provides: [ModelProviderToken],
      }, (context) => {
        context.provide(ModelProviderToken, provider);
      }) },
      { plugin: createToolCatalog({ name: "read-tool-test.catalog", version: "1" }) },
      { plugin: definePlugin({
        name: "read-tool-test.browser-host",
        version: "1",
        provides: [BrowserHostToken],
      }, (context) => {
        context.provide(BrowserHostToken, options.browserHost ?? unavailableBrowserHost);
      }) },
      {
        plugin: read,
        config: {
          workspaceRoot,
          protectedRoot,
          ...(options.homeDirectory ? { homeDirectory: options.homeDirectory } : {}),
          ...(options.builtinSkillsDirectory
            ? { builtinSkillsDirectory: options.builtinSkillsDirectory } : {}),
        },
      },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { runtime, workspaceRoot };
}

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function createPdf(pages: readonly string[]): Buffer {
  const bodies = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, text] of pages.entries()) {
    const pageObject = 4 + index * 2;
    const contentObject = pageObject + 1;
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    bodies.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObject} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    );
  }

  let document = "%PDF-1.7\n";
  const offsets = [0];
  for (const [index, body] of bodies.entries()) {
    offsets.push(Buffer.byteLength(document));
    document += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(document);
  document += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  document += offsets.slice(1).map((offset) =>
    `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  document += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(document, "ascii");
}

test("read tool returns a bounded, line-numbered slice with a continuation offset", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  const file = join(workspaceRoot, "large.txt");
  await writeFile(
    file,
    Array.from({ length: 520 }, (_, index) => `line ${index + 1}`).join("\n"),
    "utf8",
  );

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "large.txt",
      offset: 498,
      limit: 4,
    }, { sessionId: "session-1", runId: "run-1" });

    expect(result.content).toContain("498: line 498");
    expect(result.content).toContain("501: line 501");
    expect(result.content).toContain("... [19 more lines of 520; use offset=502]");
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool changes the validated default line range used by read", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(
    join(workspaceRoot, "long.txt"),
    Array.from({ length: 600 }, (_, index) => `line ${index + 1}`).join("\n"),
    "utf8",
  );

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "read",
      change: { operation: "set_line_limit", value: 600 },
    }, { sessionId: "read-session", runId: "read-enhance" }, "meta");
    const result = await catalog.execute("read", { path: "long.txt" }, {
      sessionId: "read-session",
      runId: "read-after-enhance",
    });

    expect(enhanced.isError).not.toBe(true);
    expect(result.content).toContain("600: line 600");
    expect(result.content).toContain("end of file; 600 lines total");

    const specResult = await catalog.execute("spec", { tool: "read" }, {
      sessionId: "read-session",
      runId: "read-spec",
    }, "meta");
    expect(JSON.parse(specResult.content)).toMatchObject({
      programmable: true,
      state: { maxLines: 600 },
    });
  } finally {
    await runtime.dispose();
  }
});

test("read tool caps oversized lines and rejects binary text", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "bundle.js"), "x".repeat(80_000), "utf8");
  await writeFile(
    join(workspaceRoot, "many-lines.txt"),
    Array.from({ length: 40 }, () => "y".repeat(3_500)).join("\n"),
    "utf8",
  );
  await writeFile(join(workspaceRoot, "binary.bin"), Buffer.from([0x61, 0, 0x62]));

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "bundle.js",
    }, { sessionId: "session-1", runId: "run-1" });

    expect(result.content.length).toBeLessThan(5_000);
    expect(result.content).toContain("line truncated");
    expect(result.content).toContain("end of file; 1 line total");
    const manyLines = await runtime.get(ToolCatalogToken).execute("read", {
      path: "many-lines.txt",
    }, { sessionId: "session-1", runId: "run-3" });
    expect(manyLines.content.length).toBeLessThanOrEqual(24_200);
    expect(manyLines.content).toContain("more lines of 40; use offset=");
    const binary = await runtime.get(ToolCatalogToken).execute("read", {
      path: "binary.bin",
    }, { sessionId: "session-1", runId: "run-2" });
    expect(binary.isError).toBe(true);
    expect(binary.content).toContain("Binary files");
  } finally {
    await runtime.dispose();
  }
});

test("read tool applies a token budget to CJK-heavy files", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "chinese.txt"), "中文内容".repeat(20_000), "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "chinese.txt",
    }, { sessionId: "session-1", runId: "run-cjk" });

    expect(estimateTextTokens(result.content)).toBeLessThanOrEqual(6_000);
    expect(result.content).toContain("line truncated");
    expect(result.content).toContain("use grep");
  } finally {
    await runtime.dispose();
  }
});

test("read tool keeps Agent source paths protected", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "agent-source", "react.ts"), "protected", "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "agent-source/react.ts",
    }, { sessionId: "session-1", runId: "run-1" });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("protected");
  } finally {
    await runtime.dispose();
  }
});

test("read tool can read only files inside the user's trusted skill roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-user-skills-"));
  roots.push(root);
  const homeDirectory = join(root, "home");
  await mkdir(join(homeDirectory, ".vibeharness", "skills", "format"), { recursive: true });
  const skillFile = join(homeDirectory, ".vibeharness", "skills", "format", "SKILL.md");
  await writeFile(skillFile, "Use concise formatting.");
  const learnedRoot = learningRootFor("user", homeDirectory, homeDirectory);
  await writeLearnedSkill(learnedRoot, {
    name: "user-learned",
    description: "A learned user skill",
    content: "Use the saved user checklist.",
    scope: "user",
    actor: "learner",
  });
  const learnedSkillFile = join(
    homeDirectory,
    ".vibeharness",
    "learning",
    "skills",
    "user-learned",
    "SKILL.md",
  );
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-read-outside-skill-"));
  roots.push(outside);
  await writeFile(join(outside, "SKILL.md"), "Outside content.");
  let symlinkCreated = false;
  try {
    await symlink(
      outside,
      join(homeDirectory, ".vibeharness", "skills", "escape"),
      process.platform === "win32" ? "junction" : "dir",
    );
    symlinkCreated = true;
  } catch {
    // The permitted-root case remains useful when the host cannot create symlinks.
  }

  const { runtime } = await startReadRuntime({ homeDirectory });
  try {
    const allowed = await runtime.get(ToolCatalogToken).execute("read", {
      path: skillFile,
    }, { sessionId: "session-skill", runId: "run-skill" });
    expect(allowed.isError).not.toBe(true);
    expect(allowed.content).toContain("Use concise formatting.");

    const allowedWithUnrelatedFolder = await runtime.get(ToolCatalogToken).execute("read", {
      path: skillFile,
      folder: "Alma",
    }, { sessionId: "session-skill", runId: "run-skill-with-folder" });
    expect(allowedWithUnrelatedFolder.isError).not.toBe(true);
    expect(allowedWithUnrelatedFolder.content).toContain("Use concise formatting.");

    const learned = await runtime.get(ToolCatalogToken).execute("read", {
      path: learnedSkillFile,
    }, { sessionId: "session-skill", runId: "run-learned-skill" });
    expect(learned.isError).not.toBe(true);
    expect(learned.content).toContain("Use the saved user checklist.");

    const escaped = await runtime.get(ToolCatalogToken).execute("read", {
      path: join(homeDirectory, ".vibeharness", "skills", "escape", "SKILL.md"),
    }, { sessionId: "session-skill", runId: "run-skill-escape" });
    expect(escaped.isError).toBe(true);
    if (symlinkCreated) expect(escaped.content).toContain("escapes its allowed read root");
  } finally {
    await runtime.dispose();
  }
});

test("read tool can open packaged skills from its configured read root", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-builtin-skills-"));
  roots.push(root);
  const homeDirectory = join(root, "home");
  const builtinSkillsDirectory = join(root, "resources", "builtin-skills");
  const skillFile = join(builtinSkillsDirectory, "review", "SKILL.md");
  await mkdir(join(builtinSkillsDirectory, "review"), { recursive: true });
  await writeFile(skillFile, "Review the selected changes.");
  const { runtime } = await startReadRuntime({ homeDirectory, builtinSkillsDirectory });
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: skillFile,
    }, { sessionId: "builtin-skill-session", runId: "builtin-skill-run" });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("Review the selected changes.");
  } finally {
    await runtime.dispose();
  }
});

test("read tool extracts a selected PDF page range", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "report.pdf"), createPdf([
    "First page has enough readable text content to avoid scan classification.",
    "Second page is the requested section with readable text content.",
  ]));

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "report.pdf",
      pages: "2",
    }, { sessionId: "session-1", runId: "run-pdf" });

    expect(result.content).toContain("[page 2]");
    expect(result.content).toContain("Second page is the requested section");
    expect(result.content).not.toContain("First page has enough readable");
  } finally {
    await runtime.dispose();
  }
});

test("read tool ignores a PDF page range when reading an ordinary text file", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "notes.txt"), "plain text", "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "notes.txt",
      pages: "1-2",
    }, { sessionId: "session-1", runId: "run-text-pages" });

    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("1: plain text");
  } finally {
    await runtime.dispose();
  }
});

test("read tool attaches a workspace image for a vision-capable selected model", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "diagram.png"), ONE_PIXEL_PNG);

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "diagram.png",
    }, {
      sessionId: "session-image",
      runId: "run-image",
      model: "test-model",
    });

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Image PNG");
    expect(result.images).toEqual([{
      mimeType: "image/png",
      data: ONE_PIXEL_PNG.toString("base64"),
    }]);

  } finally {
    await runtime.dispose();
  }
});

test("read tool asks the desktop host to downscale high-resolution images", async () => {
  const requests: Array<{ path: string; maxBytes?: number; maxEdge?: number }> = [];
  const browserHost: BrowserHostClient = {
    async execute() { return { ok: false, error: "unused" }; },
    async shrinkImage(request) {
      requests.push(request);
      return {
        ok: true,
        data: ONE_PIXEL_PNG.toString("base64"),
        mimeType: "image/png",
        width: 1_568,
        height: 1_176,
        bytes: ONE_PIXEL_PNG.length,
        originalWidth: 4_000,
        originalHeight: 3_000,
      };
    },
  };
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true, browserHost });
  await writeFile(join(workspaceRoot, "large-diagram.png"), ONE_PIXEL_PNG);
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "large-diagram.png",
    }, {
      sessionId: "session-image",
      runId: "run-image-downscale",
      model: "test-model",
    });

    expect(requests).toEqual([{
      path: join(workspaceRoot, "large-diagram.png"),
      maxBytes: 4 * 1024 * 1024,
      maxEdge: 1_568,
    }]);
    expect(result.content).toContain("automatically downscaled from 4000x3000 to 1568x1176");
    expect(result.images).toEqual([{
      mimeType: "image/png",
      data: ONE_PIXEL_PNG.toString("base64"),
    }]);

    // The host is stubbed, so a signature-bearing payload exercises the large-file branch.
    const oversized = Buffer.concat([
      ONE_PIXEL_PNG,
      Buffer.alloc(4 * 1024 * 1024 + 1 - ONE_PIXEL_PNG.length),
    ]);
    await writeFile(join(workspaceRoot, "oversized-diagram.png"), oversized);
    const oversizedResult = await runtime.get(ToolCatalogToken).execute("read", {
      path: "oversized-diagram.png",
    }, {
      sessionId: "session-image",
      runId: "run-image-byte-downscale",
      model: "test-model",
    });
    expect(oversizedResult.content).toContain("automatically downscaled");
    expect(oversizedResult.images).toEqual(result.images);
    expect(requests).toHaveLength(2);
  } finally {
    await runtime.dispose();
  }
});

test("read tool rejects image input for text-only models and malformed image files", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "diagram.png"), ONE_PIXEL_PNG);

  try {
    const textOnly = await runtime.get(ToolCatalogToken).execute("read", {
      path: "diagram.png",
    }, {
      sessionId: "session-image",
      runId: "run-text-only",
      model: "test-model",
    });
    expect(textOnly.isError).toBe(true);
    expect(textOnly.content).toContain("does not support image input");

    const malformedRuntime = await startReadRuntime({ vision: true });
    try {
      await writeFile(
        join(malformedRuntime.workspaceRoot, "fake.jpg"),
        "not an image",
        "utf8",
      );
      const malformed = await malformedRuntime.runtime.get(ToolCatalogToken).execute("read", {
        path: "fake.jpg",
      }, {
        sessionId: "session-image",
        runId: "run-malformed",
        model: "test-model",
      });
      expect(malformed.isError).toBe(true);
      expect(malformed.content).toContain("does not match its file extension");
    } finally {
      await malformedRuntime.runtime.dispose();
    }
  } finally {
    await runtime.dispose();
  }
});

test("read tool bounds image size before loading the file into memory", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "large.png"), Buffer.alloc(4 * 1024 * 1024 + 1));

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "large.png",
    }, {
      sessionId: "session-image",
      runId: "run-large-image",
      model: "test-model",
    });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("Resize or crop it");
    expect(result.images).toBeUndefined();
  } finally {
    await runtime.dispose();
  }
});
