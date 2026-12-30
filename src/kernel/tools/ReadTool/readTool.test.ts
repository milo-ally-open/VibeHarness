import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { createCanvas, loadImage } from "@napi-rs/canvas";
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
import { readMany } from "../ReadManyTool/readManyTool.js";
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
      {
        plugin: readMany,
        config: { workspaceRoot, protectedRoot },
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

function createPdf(pages: readonly string[], includeImage = false): Buffer {
  const bodies = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, text] of pages.entries()) {
    const pageObject = 4 + index * 2;
    const contentObject = pageObject + 1;
    const textStream = text.includes("\n")
      ? `BT /F1 8 Tf 10 TL 72 740 Td ${text.split("\n").map((line) => `(${line}) Tj`).join(" T* ")} ET`
      : `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const stream = textStream
      + (includeImage ? "\nq 200 0 0 200 100 100 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF0000> EI Q" : "");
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

function createBmp(width = 1, height = 1): Buffer {
  const rowBytes = Math.ceil(width * 3 / 4) * 4;
  const bytes = Buffer.alloc(54 + rowBytes * height);
  bytes.write("BM", 0, "ascii");
  bytes.writeUInt32LE(bytes.length, 2);
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeInt32LE(width, 18);
  bytes.writeInt32LE(height, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(24, 28);
  bytes.writeUInt32LE(rowBytes * height, 34);
  for (let offset = 54; offset < bytes.length; offset += 3) {
    bytes[offset] = 0x40;
    bytes[offset + 1] = 0x80;
    bytes[offset + 2] = 0xc0;
  }
  return bytes;
}

function createAvifHeader(width = 2000, height = 1000): Buffer {
  const bytes = Buffer.alloc(44);
  bytes.writeUInt32BE(24, 0);
  bytes.write("ftyp", 4, "ascii");
  bytes.write("mif1", 8, "ascii");
  bytes.writeUInt32BE(0, 12);
  bytes.write("avif", 16, "ascii");
  bytes.write("mif1", 20, "ascii");
  bytes.writeUInt32BE(20, 24);
  bytes.write("ispe", 28, "ascii");
  bytes.writeUInt32BE(width, 36);
  bytes.writeUInt32BE(height, 40);
  return bytes;
}

function createTiffHeader(width = 2000, height = 1000): Buffer {
  const bytes = Buffer.alloc(38);
  bytes.write("II", 0, "ascii");
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(8, 4);
  bytes.writeUInt16LE(2, 8);
  bytes.writeUInt16LE(256, 10);
  bytes.writeUInt16LE(4, 12);
  bytes.writeUInt32LE(1, 14);
  bytes.writeUInt32LE(width, 18);
  bytes.writeUInt16LE(257, 22);
  bytes.writeUInt16LE(4, 24);
  bytes.writeUInt32LE(1, 26);
  bytes.writeUInt32LE(height, 30);
  return bytes;
}

function createUncompressedTiff(): Buffer {
  const entryCount = 10;
  const ifdOffset = 8;
  const bitsOffset = ifdOffset + 2 + entryCount * 12 + 4;
  const pixelsOffset = bitsOffset + 6;
  const bytes = Buffer.alloc(pixelsOffset + 3);
  bytes.write("II", 0, "ascii");
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(ifdOffset, 4);
  bytes.writeUInt16LE(entryCount, ifdOffset);
  const writeEntry = (index: number, tag: number, type: number, count: number, value: number) => {
    const offset = ifdOffset + 2 + index * 12;
    bytes.writeUInt16LE(tag, offset);
    bytes.writeUInt16LE(type, offset + 2);
    bytes.writeUInt32LE(count, offset + 4);
    if (type === 3) bytes.writeUInt16LE(value, offset + 8);
    else bytes.writeUInt32LE(value, offset + 8);
  };
  writeEntry(0, 256, 3, 1, 1);
  writeEntry(1, 257, 3, 1, 1);
  writeEntry(2, 258, 3, 3, bitsOffset);
  writeEntry(3, 259, 3, 1, 1);
  writeEntry(4, 262, 3, 1, 2);
  writeEntry(5, 273, 4, 1, pixelsOffset);
  writeEntry(6, 277, 3, 1, 3);
  writeEntry(7, 278, 4, 1, 1);
  writeEntry(8, 279, 4, 1, 3);
  writeEntry(9, 284, 3, 1, 1);
  bytes.writeUInt32LE(0, ifdOffset + 2 + entryCount * 12);
  bytes.writeUInt16LE(8, bitsOffset);
  bytes.writeUInt16LE(8, bitsOffset + 2);
  bytes.writeUInt16LE(8, bitsOffset + 4);
  bytes.set([0x21, 0xa4, 0xff], pixelsOffset);
  return bytes;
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
    const specification = JSON.parse(specResult.content) as {
      tool?: {
        description?: string;
        inputSchema?: { properties?: Record<string, unknown>; additionalProperties?: unknown };
      };
      programmable?: boolean;
      state?: { maxLines?: number };
    };
    expect(specification).toMatchObject({
      programmable: true,
      state: { maxLines: 600 },
    });
    expect(specification.tool?.inputSchema?.properties).toHaveProperty("continuation");
    expect(specification.tool?.inputSchema?.properties).not.toHaveProperty("page_text_offset");
    expect(specification.tool?.inputSchema?.additionalProperties).toBe(false);
    expect(specification.tool?.description).not.toContain("page_text_offset");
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

test("read tool directs PDF pagination through pages", async () => {
  const { runtime } = await startReadRuntime();
  try {
    const definition = runtime.get(ToolCatalogToken).list().find((tool) => tool.definition.name === "read")?.definition;
    expect(definition?.description).toContain("For PDF page selection, pass pages");
    expect(definition?.description).toContain("omit offset/limit");
    expect(definition?.description).toContain("Do not combine pages with offset or limit");
    expect(definition?.description).toContain("Older offset/limit-only PDF calls remain accepted for compatibility");
    expect(definition?.description).not.toContain("offset/limit select PDF pages");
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

test("PDF pages ignore text pagination fields and keep legacy aliases compatible", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "report.pdf"), createPdf([
    "First page contains readable text for the PDF pagination test.",
    "Second page contains readable text for the PDF pagination test.",
  ]));
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const result = await catalog.execute("read", {
      path: "report.pdf", pages: "2", offset: 500, limit: 1,
    }, { sessionId: "session-1", runId: "run-pdf-lines" });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("[page 2]");
    expect(result.content).toContain("Second page contains readable text");
    expect(result.content).toContain('PDF page selection uses pages, so offset/limit were ignored. Example text read: { path: "report.pdf", pages: "2", modality: "text" }. Omit offset and limit.');
    expect(result.content).not.toContain("First page contains");
    const aliased = await catalog.execute("read", {
      path: "report.pdf", offset: 2, limit: 1,
    }, { sessionId: "session-1", runId: "run-pdf-alias" });
    expect(aliased.content).toContain("[page 2]");
    expect(aliased.content).toContain("Second page contains readable text");
    expect(aliased.content).not.toContain("First page contains");
    const many = await catalog.execute("read_many", {
      paths: ["report.pdf"], limit: 3,
    }, { sessionId: "session-1", runId: "run-pdf-many" });
    expect(many.isError).not.toBe(true);
    expect(many.content).toContain("[page 1]");
  } finally {
    await runtime.dispose();
  }
});

test("rejects misspelled read arguments with a file-aware correction before reading", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  await writeFile(join(workspaceRoot, "report.pdf"), createPdf([
    "First page should not be returned for a misspelled page selector.",
    "Second page should not be returned for a misspelled page selector.",
  ]));
  await writeFile(join(workspaceRoot, "notes.md"), "ordinary Markdown text");
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const pdf = await catalog.execute("read", {
      path: "report.pdf", pagess: "2",
    }, { sessionId: "session-1", runId: "run-read-unknown-pdf-key" });
    expect(pdf.isError).toBe(true);
    expect(pdf.content).toContain('"pagess" (did you mean "pages"?)');
    expect(pdf.content).toContain('No file was read. For PDF page selection, use { path: "report.pdf", pages: "1-3", modality: "text" }');
    expect(pdf.content).not.toContain("Second page should not be returned");

    const markdown = await catalog.execute("read", {
      path: "notes.md", offest: 1,
    }, { sessionId: "session-1", runId: "run-read-unknown-text-key" });
    expect(markdown.isError).toBe(true);
    expect(markdown.content).toContain('"offest" (did you mean "offset"?)');
    expect(markdown.content).toContain('For ordinary text and code, use { path: "notes.md" }; for a line range use { path: "notes.md", offset: 1, limit: 400 }.');
    expect(markdown.content).not.toContain("ordinary Markdown text");
  } finally {
    await runtime.dispose();
  }
});

test("read resumes dense PDF text with an opaque continuation and guides stale arguments on ordinary files", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  const lines = [...Array.from({ length: 65 }, () => "A".repeat(78)), "ENDMARKER"];
  await writeFile(join(workspaceRoot, "dense.pdf"), createPdf([lines.join("\n")]));
  await writeFile(join(workspaceRoot, "notes.md"), "ordinary Markdown text");
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = { sessionId: "session-1", runId: "run-pdf-continuation" };
    const first = await catalog.execute("read", { path: "dense.pdf", pages: "1", modality: "text" }, context);
    const continuation = /continuation="([^"]+)"/u.exec(first.content)?.[1];
    expect(continuation).toBeDefined();
    expect(first.content).not.toContain("page_text_offset");
    const next = await catalog.execute("read", {
      path: "dense.pdf", continuation,
    }, context);
    expect(next.isError).not.toBe(true);
    expect(next.content).toContain("ENDMARKER");
    expect(next.images).toBeUndefined();
    const markdown = await catalog.execute("read", { path: "notes.md", page_text_offset: 1 }, context);
    expect(markdown.isError).not.toBe(true);
    expect(markdown.content).toContain("ordinary Markdown text");
    expect(markdown.content).toContain("Ignored legacy page_text_offset");
    expect(markdown.content).toContain('For ordinary text use { path: "notes.md" }');
    expect(markdown.content).toContain('offset: 1, limit: 400');
    expect(markdown.content).not.toContain("only available when reading PDF");
    const legacyPdfOffset = await catalog.execute("read", {
      path: "dense.pdf", pages: "1", modality: "text", page_text_offset: 24,
    }, context);
    expect(legacyPdfOffset.isError).not.toBe(true);
    expect(legacyPdfOffset.content).toContain('For PDF text use { path: "dense.pdf", pages: "1", modality: "text" }');
    const staleContinuation = await catalog.execute("read", {
      path: "notes.md", continuation,
    }, context);
    expect(staleContinuation.isError).not.toBe(true);
    expect(staleContinuation.content).toContain("Ignored continuation because it belongs to a previous partial read of another file");
    expect(staleContinuation.content).toContain("offset and limit");
  } finally {
    await runtime.dispose();
  }
});

test("read gives a friendly error when a PDF continuation is invalidated by file changes", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime();
  const path = join(workspaceRoot, "changed.pdf");
  await writeFile(path, createPdf([[...Array.from({ length: 65 }, () => "A".repeat(78)), "ENDMARKER"].join("\n")]));
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = { sessionId: "session-1", runId: "run-pdf-stale-continuation" };
    const first = await catalog.execute("read", { path: "changed.pdf", pages: "1", modality: "text" }, context);
    const continuation = /continuation="([^"]+)"/u.exec(first.content)?.[1];
    expect(continuation).toBeDefined();
    await writeFile(path, createPdf(["This is replacement document content."]));
    const resumed = await catalog.execute("read", { path: "changed.pdf", continuation }, context);
    expect(resumed.isError).toBe(true);
    expect(resumed.content).toContain("This PDF changed after the continuation was created");
    expect(resumed.content).toContain("Read the page again without continuation");
  } finally {
    await runtime.dispose();
  }
});

test("read renders selected PDF pages for vision models and can omit images", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "diagram.pdf"), createPdf(["Page one", "Page two"]));
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = { sessionId: "session-visual", runId: "run-visual", model: "test-model" };
    const result = await catalog.execute("read", { path: "diagram.pdf", pages: "2" }, context);
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("Visual pages attached: PDF page 2");
    expect(result.images?.[0]?.label).toBe("PDF page 2");
    expect(Buffer.from(result.images![0]!.data, "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const textOnly = await catalog.execute("read", { path: "diagram.pdf", pages: "2", include_images: false }, context);
    expect(textOnly.images).toBeUndefined();
    const imageOnly = await catalog.execute("read", { path: "diagram.pdf", pages: "2", modality: "image" }, context);
    expect(imageOnly.images?.[0]?.label).toBe("PDF page 2");
    expect(imageOnly.content).not.toContain("Page two");
    const staleContinuation = await catalog.execute("read", {
      path: "diagram.pdf", pages: "2", modality: "image", continuation: "not-a-pdf-cursor",
    }, context);
    expect(staleContinuation.isError).not.toBe(true);
    expect(staleContinuation.images?.[0]?.label).toBe("PDF page 2");
    expect(staleContinuation.content).toContain("Ignored continuation because PDF continuation resumes text only");
    const both = await catalog.execute("read", { path: "diagram.pdf", pages: "2", modality: "both" }, context);
    expect(both.content).toContain("Page two");
    expect(both.images?.[0]?.label).toBe("PDF page 2");
  } finally { await runtime.dispose(); }
});

test("read preserves raster content on a PDF page without extractable text", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "scan.pdf"), createPdf([""], true));
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "scan.pdf", pages: "1" }, {
      sessionId: "session-scan", runId: "run-scan", model: "test-model",
    });
    expect(result.content).toContain("no extractable text");
    const image = await loadImage(Buffer.from(result.images![0]!.data, "base64"));
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const [red, green, blue] = context.getImageData(Math.round(image.width * 200 / 612), Math.round(image.height * (1 - 200 / 792)), 1, 1).data;
    expect(red).toBeGreaterThan(200);
    expect(green).toBeLessThan(60);
    expect(blue).toBeLessThan(60);
  } finally { await runtime.dispose(); }
});

test("read attaches embedded Word images for vision models", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  const xml = {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word sample</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
  };
  await writeFile(join(workspaceRoot, "diagram.docx"), zipSync({
    ...Object.fromEntries(Object.entries(xml).map(([key, value]) => [key, strToU8(value)])),
    "word/media/image1.png": ONE_PIXEL_PNG,
  }));
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "diagram.docx" }, {
      sessionId: "session-visual", runId: "run-word", model: "test-model",
    });
    expect(result.content).toContain("Word sample");
    expect(result.images?.[0]?.label).toBe("word/media/image1.png");
    expect(result.images?.[0]?.mimeType).toBe("image/png");
    const pages = await runtime.get(ToolCatalogToken).execute("read", { path: "diagram.docx", modality: "image", pages: "1" }, {
      sessionId: "session-visual", runId: "run-word-pages", model: "test-model",
    });
    expect(pages.images?.[0]?.label).toBe("Office page 1");
    expect(pages.content).not.toContain("Word sample");
    const selected = await runtime.get(ToolCatalogToken).execute("read", { path: "diagram.docx", pages: "1" }, {
      sessionId: "session-visual", runId: "run-word-selected", model: "test-model",
    });
    expect(selected.images?.[0]?.label).toBe("Office page 1");
  } finally { await runtime.dispose(); }
});

test("read supports OpenDocument text and embedded images without claiming page-layout previews", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
    xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"`;
  await writeFile(join(workspaceRoot, "notes.odt"), zipSync({
    "content.xml": strToU8(`<office:document-content ${namespaces}><office:body><office:text><text:h>Notes</text:h><text:p>Embedded text</text:p></office:text></office:body></office:document-content>`),
    "Pictures/figure.png": ONE_PIXEL_PNG,
  }));
  await writeFile(join(workspaceRoot, "deck.odp"), zipSync({
    "content.xml": strToU8(`<office:document-content ${namespaces}><office:body><office:presentation><draw:page draw:name="Overview"><draw:frame><draw:text-box><text:p>Slide text</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`),
    "Pictures/slide.png": ONE_PIXEL_PNG,
  }));
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = { sessionId: "session-odf", runId: "run-odf", model: "test-model" };
    const document = await catalog.execute("read", { path: "notes.odt" }, context);
    expect(document.content).toContain("Embedded text");
    expect(document.images?.map((image) => image.label)).toEqual(["Pictures/figure.png"]);

    const presentation = await catalog.execute("read", { path: "deck.odp" }, context);
    expect(presentation.content).toContain("[Slide Overview]");
    expect(presentation.content).toContain("Slide text");
    expect(presentation.images?.map((image) => image.label)).toEqual(["Pictures/slide.png"]);
    const batch = await catalog.execute("read_many", { paths: ["notes.odt"] }, context);
    expect(batch.content).toContain("Embedded text");
    expect(batch.images?.map((image) => image.label)).toEqual(["notes.odt · Pictures/figure.png"]);
    const unsupportedPageSelection = await catalog.execute("read", {
      path: "deck.odp", pages: "1", modality: "image",
    }, context);
    expect(unsupportedPageSelection.isError).toBe(true);
    expect(unsupportedPageSelection.content).toContain("Page selection is unavailable for ODT/ODP");
  } finally { await runtime.dispose(); }
});

test("read returns the selected spreadsheet's images without mixing sheets", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  const xlsx = await import("@e965/xlsx");
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["first"]]), "First");
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["second"]]), "Second");
  const parts = unzipSync(new Uint8Array(xlsx.write(book, { type: "buffer", bookType: "xlsx" })));
  const rel = (type: string, target: string) => `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;
  for (const index of [1, 2]) {
    parts[`xl/worksheets/_rels/sheet${index}.xml.rels`] = strToU8(rel("drawing", `../drawings/drawing${index}.xml`));
    parts[`xl/drawings/_rels/drawing${index}.xml.rels`] = strToU8(rel("image", `../media/image${index}.png`));
    parts[`xl/media/image${index}.png`] = ONE_PIXEL_PNG;
  }
  await writeFile(join(workspaceRoot, "book.xlsx"), zipSync(parts));
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", {
      path: "book.xlsx", sheet: "Second", modality: "both",
    }, { sessionId: "session-visual", runId: "run-sheet", model: "test-model" });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("second");
    expect(result.images?.map((image) => image.label)).toContain("xl/media/image2.png");
    expect(result.images?.map((image) => image.label)).not.toContain("xl/media/image1.png");
  } finally { await runtime.dispose(); }
});

test("read chooses text, generated source images, or both on demand", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "example.ts"), "const answer = 42;\nexport { answer };\n");
  const context = { sessionId: "session-modes", runId: "run-modes", model: "test-model" };
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const text = await catalog.execute("read", { path: "example.ts", modality: "text" }, context);
    const image = await catalog.execute("read", { path: "example.ts", modality: "image" }, context);
    const both = await catalog.execute("read", { path: "example.ts", modality: "both" }, context);
    expect(text.content).toContain("const answer");
    expect(text.images).toBeUndefined();
    expect(image.content).not.toContain("const answer");
    expect(image.images?.[0]?.label).toBe("Generated text preview");
    expect(both.content).toContain("const answer");
    expect(both.images).toHaveLength(1);
    const batch = await catalog.execute("read_many", { paths: ["example.ts"], modality: "both" }, context);
    expect(batch.content).toContain("const answer");
    expect(batch.images?.[0]?.label).toContain("example.ts");
  } finally { await runtime.dispose(); }
});

test("read_many selects visual output per file in auto mode and honors text mode", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "diagram.png"), ONE_PIXEL_PNG);
  await writeFile(join(workspaceRoot, "notes.txt"), "Notes for the diagram.");
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = { sessionId: "session-batch-visual", runId: "run-batch-visual", model: "test-model" };
    const result = await catalog.execute("read_many", { paths: ["diagram.png", "notes.txt"] }, context);
    expect(result.images).toHaveLength(1);
    expect(result.images?.[0]?.label).toContain("diagram.png");
    expect(result.content).toContain("Notes for the diagram.");
    const textOnly = await catalog.execute("read_many", {
      paths: ["diagram.png", "notes.txt"], modality: "text",
    }, context);
    expect(textOnly.images).toBeUndefined();
    expect(textOnly.content).toContain("metadata only");
  } finally { await runtime.dispose(); }
});

test("read_many preserves document text when earlier files exhaust the visual budget", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  const paths = Array.from({ length: 8 }, (_, index) => `image-${index}.png`);
  await Promise.all(paths.map((path) => writeFile(join(workspaceRoot, path), ONE_PIXEL_PNG)));
  await writeFile(join(workspaceRoot, "notes.docx"), zipSync({
    "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Remaining document text</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'),
  }));
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read_many", {
      paths: [...paths, "notes.docx"],
    }, { sessionId: "batch-budget", runId: "batch-budget", model: "test-model" });
    expect(result.images).toHaveLength(8);
    expect(result.content).toContain("Remaining document text");
    expect(result.content).toContain("Visual batch limit reached");
  } finally { await runtime.dispose(); }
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
  const largeHeader = Buffer.from(ONE_PIXEL_PNG);
  largeHeader.writeUInt32BE(4000, 16);
  largeHeader.writeUInt32BE(3000, 20);
  await writeFile(join(workspaceRoot, "large-diagram.png"), largeHeader);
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

test("read converts BMP locally to a model-friendly image", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "diagram.bmp"), createBmp());
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "diagram.bmp" }, {
      sessionId: "session-bmp", runId: "run-bmp", model: "test-model",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Image BMP");
    expect(result.content).toContain("converted from BMP to JPEG");
    expect(result.images?.[0]?.mimeType).toBe("image/jpeg");
    expect([...Buffer.from(result.images?.[0]?.data ?? "", "base64").subarray(0, 2)]).toEqual([0xff, 0xd8]);
  } finally { await runtime.dispose(); }
});

test("read decodes AVIF locally when the desktop host is unavailable", async () => {
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(2, 2);
  const context = canvas.getContext("2d");
  context.fillStyle = "#45a8ff";
  context.fillRect(0, 0, 2, 2);
  const avif = await canvas.encode("avif");
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "photo.avif"), avif);
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "photo.avif" }, {
      sessionId: "session-avif-local", runId: "run-avif-local", model: "test-model",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Image AVIF");
    expect(result.content).toContain("converted from AVIF to JPEG");
    expect(result.images?.[0]?.mimeType).toBe("image/jpeg");
  } finally { await runtime.dispose(); }
});

test("read recognizes AVIF and TIFF and normalizes them through the desktop image host", async () => {
  const requests: string[] = [];
  const browserHost: BrowserHostClient = {
    async execute() { return { ok: false, error: "unused" }; },
    async shrinkImage(request) {
      requests.push(request.path);
      return {
        ok: true,
        data: ONE_PIXEL_PNG.toString("base64"),
        mimeType: "image/png",
        width: 1568,
        height: 784,
        bytes: ONE_PIXEL_PNG.length,
        originalWidth: 2000,
        originalHeight: 1000,
      };
    },
  };
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true, browserHost });
  await writeFile(join(workspaceRoot, "diagram.avif"), createAvifHeader());
  await writeFile(join(workspaceRoot, "diagram.tiff"), createTiffHeader());
  try {
    for (const path of ["diagram.avif", "diagram.tiff"]) {
      const result = await runtime.get(ToolCatalogToken).execute("read", { path }, {
        sessionId: "session-raster", runId: `run-${path}`, model: "test-model",
      });
      expect(result.isError).toBeUndefined();
      expect(result.content).toContain(`converted from ${path.endsWith("avif") ? "AVIF" : "TIFF"} to PNG`);
      expect(result.images?.[0]?.mimeType).toBe("image/png");
    }
    expect(requests).toEqual([join(workspaceRoot, "diagram.avif"), join(workspaceRoot, "diagram.tiff")]);
  } finally { await runtime.dispose(); }
});

test("read decodes a TIFF image locally when the desktop host is unavailable", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  await writeFile(join(workspaceRoot, "photo.tif"), createUncompressedTiff());
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "photo.tif" }, {
      sessionId: "session-tiff-local", runId: "run-tiff-local", model: "test-model",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Image TIF");
    expect(result.content).toContain("converted from TIF to JPEG");
    expect(result.images?.[0]?.mimeType).toBe("image/jpeg");
  } finally { await runtime.dispose(); }
});

test("read validates a large AVIF using compatible brands in the bounded file prefix", async () => {
  const requests: string[] = [];
  const browserHost: BrowserHostClient = {
    async execute() { return { ok: false, error: "unused" }; },
    async shrinkImage(request) {
      requests.push(request.path);
      return {
        ok: true,
        data: ONE_PIXEL_PNG.toString("base64"),
        mimeType: "image/png",
        bytes: ONE_PIXEL_PNG.length,
      };
    },
  };
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true, browserHost });
  const avif = Buffer.alloc(4 * 1024 * 1024 + 1);
  createAvifHeader().copy(avif);
  await writeFile(join(workspaceRoot, "large.avif"), avif);
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "large.avif" }, {
      sessionId: "session-large-avif", runId: "run-large-avif", model: "test-model",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Image AVIF");
    expect(result.images?.[0]?.mimeType).toBe("image/png");
    expect(requests).toEqual([join(workspaceRoot, "large.avif")]);
  } finally { await runtime.dispose(); }
});

test("read downscales large images locally without a desktop host", async () => {
  const { runtime, workspaceRoot } = await startReadRuntime({ vision: true });
  const canvas = createCanvas(2000, 1000);
  canvas.getContext("2d").fillRect(0, 0, 2000, 1000);
  await writeFile(join(workspaceRoot, "large.png"), canvas.toBuffer("image/png"));
  try {
    const result = await runtime.get(ToolCatalogToken).execute("read", { path: "large.png", modality: "image" }, {
      sessionId: "session-local", runId: "run-local", model: "test-model",
    });
    expect(result.content).toContain("automatically downscaled from 2000x1000 to 1568x784");
    expect(result.images?.[0]?.mimeType).toBe("image/jpeg");
  } finally { await runtime.dispose(); }
});

test("read returns image metadata for text models and rejects unsupported visual requests or malformed images", async () => {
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
    expect(textOnly.isError).not.toBe(true);
    expect(textOnly.content).toContain("metadata only");
    expect(textOnly.images).toBeUndefined();
    const visual = await runtime.get(ToolCatalogToken).execute("read", { path: "diagram.png", modality: "image" }, {
      sessionId: "session-image", runId: "run-visual", model: "test-model",
    });
    expect(visual.isError).toBe(true);
    expect(visual.content).toContain("vision-capable model");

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
