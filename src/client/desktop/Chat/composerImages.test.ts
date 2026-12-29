import { expect, test } from "bun:test";
import { MAX_IMAGE_BASE64_LENGTH } from "@vibeharness/model";
import { prepareComposerImage } from "./composerImages.js";

test("large images are resized before their single base64 encoding", async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ["document", "createImageBitmap", "FileReader"];
  const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  let closed = 0;
  let encodings = 0;
  let resized = 0;
  try {
    globals.createImageBitmap = async () => ({ width: 4000, height: 2000, close: () => { closed++; } });
    globals.document = { createElement: () => ({
      getContext: () => ({ drawImage: () => { resized++; } }),
      toBlob: (callback: (blob: Blob) => void) => callback(new Blob(["small"], { type: "image/png" })),
    }) };
    globals.FileReader = class {
      result = "";
      onload?: () => void;
      readAsDataURL(blob: Blob) {
        encodings++;
        void blob.arrayBuffer().then((bytes) => {
          this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
          this.onload?.();
        });
      }
    };
    const original = new File([new Uint8Array(Math.ceil(MAX_IMAGE_BASE64_LENGTH * 3 / 4) + 1)], "large.png", { type: "image/png" });
    const result = await prepareComposerImage(original);
    expect(result.data).toBe(Buffer.from("small").toString("base64"));
    expect(result.mimeType).toBe("image/png");
    expect([closed, encodings, resized]).toEqual([1, 1, 1]);
  } finally {
    names.forEach((name, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globals[name];
    });
  }
});
