import { expect, test } from "bun:test";
import { exportSessionMarkdown } from "./SessionExport.js";

test("exports a session with metadata and role-labelled transcript", () => {
  const markdown = exportSessionMarkdown({
    id: "session-123",
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T10:05:00.000Z"),
    messages: [
      { role: "user", content: "Find the bug." },
      { role: "assistant", content: "I found it.\n" },
      { role: "tool", name: "read`,secret", content: "src/main.ts" },
    ],
  }, "Bug report\n# injected heading");

  expect(markdown).toContain("# Bug report \\# injected heading");
  expect(markdown).toContain("- Session: `session-123`");
  expect(markdown).toContain("## 用户\n\nFind the bug.");
  expect(markdown).toContain("## VibeHarness\n\nI found it.");
  expect(markdown).toContain("## 工具：read\\`,secret\n\nsrc/main.ts");
});
