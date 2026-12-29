import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAudioMetadata } from "./audioMetadata.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
test("audio inspection uses a local-only ffprobe invocation", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-audio-"));
  roots.push(root);
  const file = join(root, "clip.wav");
  await writeFile(file, Buffer.alloc(10));
  const output = await readAudioMetadata(file, undefined, async (_command, args) => {
    expect(args).toContain("-protocol_whitelist");
    expect(args).toContain("file,crypto,data");
    return { status: 0, stderr: "", stdout: JSON.stringify({ streams: [{ codec_type: "audio", channels: 2 }], format: { duration: "3" } }) };
  });
  expect(output).toContain('"channels": 2');
  expect(output).toContain("not transcribed");
});
