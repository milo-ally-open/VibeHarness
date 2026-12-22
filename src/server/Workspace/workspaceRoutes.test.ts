import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const roots: string[] = [];
const keys = ["VIBEHARNESS_WORKSPACE_ROOT", "VIBEHARNESS_CONFIG_DIR", "XDG_DATA_HOME"] as const;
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
