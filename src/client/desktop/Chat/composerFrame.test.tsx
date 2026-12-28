import { expect, test } from "bun:test";
import { resizeComposerTextarea } from "./composerFrame.js";

test("composer text area grows with its draft and scrolls only after its height cap", () => {
  const textarea = {
    scrollHeight: 118,
    style: { height: "", overflowY: "" },
  } as unknown as HTMLTextAreaElement;

  resizeComposerTextarea(textarea);

  expect(textarea.style.height).toBe("118px");
  expect(textarea.style.overflowY).toBe("hidden");

  Object.defineProperty(textarea, "scrollHeight", { value: 310, configurable: true });
  resizeComposerTextarea(textarea);

  expect(textarea.style.height).toBe("220px");
  expect(textarea.style.overflowY).toBe("auto");
});
