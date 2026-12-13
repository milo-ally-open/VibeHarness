import { expect, test } from "bun:test";
import { selectRecentConversationMessages } from "./context.js";

test("keeps leading system messages when selecting a recent window", () => {
  const system = { role: "system", content: "Stable instructions." };
  const messages = [
    system,
    { role: "user", content: "Old request." },
    { role: "assistant", content: "Old answer." },
    { role: "user", content: "Current request." },
  ];

  expect(selectRecentConversationMessages(messages, 2)).toEqual([
    system,
    messages[2]!,
    messages[3]!,
  ]);
});

test("keeps assistant tool calls together with their tool results", () => {
  const toolTurn = [
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call-1", name: "read", arguments: {} }],
    },
    { role: "tool", content: "file contents", toolCallId: "call-1" },
  ];
  const messages = [
    { role: "user", content: "Old request." },
    ...toolTurn,
    { role: "assistant", content: "I read the file." },
    { role: "user", content: "Continue." },
  ];

  expect(selectRecentConversationMessages(messages, 3)).toEqual([
    ...toolTurn,
    messages[3]!,
    messages[4]!,
  ]);
});

test("returns the original message list when it already fits", () => {
  const messages = [{ role: "user", content: "Short request." }];

  expect(selectRecentConversationMessages(messages, 2)).toBe(messages);
});
