import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const roots: string[] = [];
const keys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_WORKSPACE_ID",
  "VIBEHARNESS_WORKSPACE_NAME",
  "VIBEHARNESS_WORKSPACE_FOLDERS",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previous = new Map(keys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  for (const key of keys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("workspace routes browse and read files inside the configured workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workspace-routes-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "src"), { recursive: true });
  await writeFile(join(workspace, "src", "agent.ts"), "export const ready = true;\n", "utf8");
  await writeFile(join(workspace, "src", "book.xlsx"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2]));
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const workspaceResponse = await fetch(`${baseUrl}/api/workspace`);
    expect(await workspaceResponse.json()).toEqual({ path: workspace });

    const filesResponse = await fetch(`${baseUrl}/api/workspace/files?path=src`);
    expect(filesResponse.status).toBe(200);
    expect(await filesResponse.json()).toMatchObject({
      entries: [{ name: "agent.ts", type: "file" }, { name: "book.xlsx", type: "file" }],
    });

    const quickOpenResponse = await fetch(
      `${baseUrl}/api/workspace/files?recursive=true`,
    );
    expect(quickOpenResponse.status).toBe(200);
    expect(await quickOpenResponse.json()).toEqual({ files: ["src/agent.ts", "src/book.xlsx"] });

    let searchResult: { entries: Array<{ path: string; type: string }>; indexing: boolean } | undefined;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const search = await fetch(`${baseUrl}/api/workspace/search?query=bk.xlsx`);
      expect(search.status).toBe(200);
      searchResult = await search.json() as typeof searchResult;
      if (!searchResult?.indexing) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(searchResult).toMatchObject({ entries: [{ path: "src/book.xlsx", type: "file" }], indexing: false });

    const attachmentResponse = await fetch(`${baseUrl}/api/attachments`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "notes.txt", data: Buffer.from("attached notes").toString("base64") }),
    });
    expect(attachmentResponse.status).toBe(201);
    const attachment = await attachmentResponse.json() as { path: string; name: string };
    expect(attachment.name).toBe("notes.txt");
    expect(await readFile(join(workspace, attachment.path), "utf8")).toBe("attached notes");
    const invalidAttachment = await fetch(`${baseUrl}/api/attachments`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "../outside.txt", data: "YQ==" }),
    });
    expect(invalidAttachment.status).toBe(400);

    const binaryData = Buffer.alloc(17 * 1024 * 1024 + 7, 0x5a);
    const binaryResponse = await fetch(`${baseUrl}/api/attachments/binary?name=${encodeURIComponent("录屏.mp4")}`, {
      method: "POST", headers: { "content-type": "application/octet-stream" }, body: binaryData,
    });
    expect(binaryResponse.status).toBe(201);
    const binaryAttachment = await binaryResponse.json() as { path: string; name: string };
    expect(binaryAttachment.name).toBe("录屏.mp4");
    expect(await readFile(join(workspace, binaryAttachment.path))).toEqual(binaryData);
    const badBinary = await fetch(`${baseUrl}/api/attachments/binary?name=..%2Foutside.txt`, {
      method: "POST", body: "data",
    });
    expect(badBinary.status).toBe(400);

    const fileResponse = await fetch(`${baseUrl}/api/workspace/file?path=src/agent.ts`);
    expect(fileResponse.status).toBe(200);
    expect(await fileResponse.json()).toMatchObject({
      content: "export const ready = true;\n",
    });

    const rawResponse = await fetch(`${baseUrl}/api/workspace/raw?path=src/book.xlsx`);
    expect(rawResponse.status).toBe(200);
    const rawFile = await rawResponse.json() as { contentBase64: string; revision: string; mime: string };
    expect(rawFile.mime).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(Buffer.from(rawFile.contentBase64, "base64")).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2]));

    for (const [name, mime] of [
      ["diagram.avif", "image/avif"], ["diagram.bmp", "image/bmp"],
      ["diagram.tif", "image/tiff"], ["diagram.tiff", "image/tiff"], ["icon.ico", "image/x-icon"],
    ] as const) {
      await writeFile(join(workspace, "src", name), Buffer.from([0]));
      const response = await fetch(`${baseUrl}/api/workspace/raw?path=${encodeURIComponent(`src/${name}`)}`);
      expect(response.status).toBe(200);
      expect((await response.json() as { mime: string }).mime).toBe(mime);
    }

    const rawSaveResponse = await fetch(`${baseUrl}/api/workspace/raw`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "src/book.xlsx",
        contentBase64: Buffer.from([0x50, 0x4b, 0x05, 0x06, 3, 4]).toString("base64"),
        expectedRevision: rawFile.revision,
      }),
    });
    expect(rawSaveResponse.status).toBe(200);
    expect(await readFile(join(workspace, "src", "book.xlsx"))).toEqual(Buffer.from([0x50, 0x4b, 0x05, 0x06, 3, 4]));

    const staleRawSaveResponse = await fetch(`${baseUrl}/api/workspace/raw`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "src/book.xlsx", contentBase64: "AA==", expectedRevision: rawFile.revision }),
    });
    expect(staleRawSaveResponse.status).toBe(409);

    const convertedFileResponse = await fetch(`${baseUrl}/api/workspace/raw`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "src/converted.xlsx", contentBase64: Buffer.from([0x50, 0x4b, 0x07]).toString("base64") }),
    });
    expect(convertedFileResponse.status).toBe(201);
    expect(await readFile(join(workspace, "src", "converted.xlsx"))).toEqual(Buffer.from([0x50, 0x4b, 0x07]));

    const occupiedConversionPathResponse = await fetch(`${baseUrl}/api/workspace/raw`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "src/converted.xlsx", contentBase64: "AA==" }),
    });
    expect(occupiedConversionPathResponse.status).toBe(409);

    const saveResponse = await fetch(`${baseUrl}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "src/agent.ts",
        expectedContent: "export const ready = true;\n",
        content: "export const ready = false;\n",
      }),
    });
    expect(saveResponse.status).toBe(200);
    expect(await readFile(join(workspace, "src", "agent.ts"), "utf8"))
      .toBe("export const ready = false;\n");

    const staleSaveResponse = await fetch(`${baseUrl}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "src/agent.ts",
        expectedContent: "export const ready = true;\n",
        content: "export const ready = true;\n",
      }),
    });
    expect(staleSaveResponse.status).toBe(409);
    expect(await readFile(join(workspace, "src", "agent.ts"), "utf8"))
      .toBe("export const ready = false;\n");

    const escapedResponse = await fetch(`${baseUrl}/api/workspace/file?path=../outside.txt`);
    expect(escapedResponse.status).toBe(400);
    const escapedSaveResponse = await fetch(`${baseUrl}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "../outside.txt", expectedContent: "", content: "unsafe" }),
    });
    expect(escapedSaveResponse.status).toBe(400);
  } finally {
    await server.close();
  }
}, 20_000);

test("workspace routes isolate and write equally across multi-folder workspace definitions", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-multi-workspace-routes-"));
  roots.push(root);
  const frontend = join(root, "frontend");
  const backend = join(root, "backend");
  await mkdir(join(frontend, "src"), { recursive: true });
  await mkdir(join(backend, "api"), { recursive: true });
  await writeFile(join(frontend, "src", "app.ts"), "export const ui = 1;\n", "utf8");
  await writeFile(join(backend, "api", "server.ts"), "export const api = 2;\n", "utf8");

  process.env.VIBEHARNESS_WORKSPACE_ROOT = frontend;
  process.env.VIBEHARNESS_WORKSPACE_ID = "ws-equal-123";
  process.env.VIBEHARNESS_WORKSPACE_NAME = "Fullstack";
  process.env.VIBEHARNESS_WORKSPACE_FOLDERS = JSON.stringify([
    { id: "fe", alias: "frontend", path: frontend },
    { id: "be", alias: "backend", path: backend, readOnly: true },
  ]);
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const foldersResponse = await fetch(`${baseUrl}/api/workspace/folders`);
    expect(foldersResponse.status).toBe(200);
    expect(await foldersResponse.json()).toEqual({
      id: "ws-equal-123",
      name: "Fullstack",
      folders: [
        { id: "fe", alias: "frontend", path: frontend },
        { id: "be", alias: "backend", path: backend },
      ],
    });

    const backendFile = await fetch(`${baseUrl}/api/workspace/file?folder=be&path=api/server.ts`);
    expect(backendFile.status).toBe(200);
    expect(await backendFile.json()).toMatchObject({ content: "export const api = 2;\n" });

    const quickOpen = await fetch(`${baseUrl}/api/workspace/files?recursive=true`);
    expect(quickOpen.status).toBe(200);
    expect(await quickOpen.json()).toEqual({
      files: ["frontend/src/app.ts", "backend/api/server.ts"],
      items: [
        { folderId: "fe", alias: "frontend", path: "src/app.ts", displayPath: "frontend/src/app.ts" },
        { folderId: "be", alias: "backend", path: "api/server.ts", displayPath: "backend/api/server.ts" },
      ],
    });

    const uploadBytes = Buffer.from([0, 1, 2, 255]);
    const uploadResponse = await fetch(
      `${baseUrl}/api/attachments/binary?folder=backend&name=${encodeURIComponent("slides.pptx")}`,
      { method: "POST", headers: { "content-type": "application/octet-stream" }, body: uploadBytes },
    );
    expect(uploadResponse.status).toBe(201);
    const upload = await uploadResponse.json() as { path: string; name: string };
    expect(upload).toMatchObject({ name: "slides.pptx" });
    expect(upload.path).toMatch(/^backend\/\.vibeharness\/attachments\//);
    expect(await readFile(join(root, upload.path))).toEqual(uploadBytes);

    const readonlyWrite = await fetch(`${baseUrl}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        folder: "backend",
        path: "api/server.ts",
        expectedContent: "export const api = 2;\n",
        content: "export const api = 9;\n",
      }),
    });
    expect(readonlyWrite.status).toBe(200);
  } finally {
    await server.close();
  }
}, 20_000);
