import { expect, test } from "bun:test";
import { formatToolRejection, serializeToolArguments } from "./toolFeedback.js";

test("invalid argument feedback names the tool and tells the model how to retry", () => {
  const feedback = formatToolRejection({
    tool: "read",
    kind: "invalid_arguments",
    reason: "Required field 'path' is missing.",
    rawArguments: "{}",
    availableTools: ["read", "write", "exec"],
  });

  expect(feedback).toContain("Tool call rejected (invalid_arguments).");
  expect(feedback).toContain("Required field 'path' is missing.");
  expect(feedback).toContain("Arguments received: {}");
  expect(feedback).toContain("matching the input schema and call read again");
  expect(feedback).toContain("Available now: read, write, exec");
});

test("unavailable-tool feedback lists only the supplied active tool surface", () => {
  const feedback = formatToolRejection({
    tool: "browser_click",
    kind: "unavailable",
    reason: "Tool 'browser_click' is not available on the task surface.",
    availableTools: ["read", "write", "exec"],
    maxTools: 2,
  });

  expect(feedback).toContain("Do not retry this unavailable name.");
  expect(feedback).toContain("Available now: read, write, …");
  expect(feedback).not.toContain("tool_search");
});

test("raw arguments are flattened, bounded, and safe to serialize", () => {
  const raw = `{"text":"${"x".repeat(400)}"}`;
  const feedback = formatToolRejection({
    tool: "read",
    kind: "invalid_arguments",
    reason: "Invalid schema.",
    rawArguments: raw,
  });
  const line = feedback.split("\n").find((value) => value.startsWith("Arguments received:"));

  expect(line).toBeDefined();
  expect(line!.length).toBeLessThan(280);
  expect(line!.endsWith("…")).toBe(true);
  expect(serializeToolArguments({ path: "src/main.ts" })).toBe('{"path":"src/main.ts"}');
  expect(serializeToolArguments(undefined)).toBeUndefined();
});
