import { describe, expect, it } from "bun:test";
import {
  createToolProgressSampler,
  summarizeToolCalls,
} from "./toolProgress.js";

describe("tool call progress", () => {
  it("exposes only a complete path from partial JSON arguments", () => {
    expect(summarizeToolCalls([{
      name: "write_file",
      arguments: '{"path":"src\\\\agent.ts","content":"unfinished',
    }])).toMatchObject({
      count: 1,
      tool: "write_file",
      path: "src\\agent.ts",
    });

    expect(summarizeToolCalls([{
      name: "write_file",
      arguments: '{"path":"src/agent.',
    }]).path).toBeUndefined();
  });

  it("reports a new tool immediately and throttles argument-only chunks", () => {
    const sampler = createToolProgressSampler();
    const first = { name: "write_file", arguments: '{"path":"a.ts","content":"' };
    expect(sampler([first])).toMatchObject({ tool: "write_file", path: "a.ts" });

    first.arguments += "x".repeat(400);
    expect(sampler([first])).toBeNull();

    first.arguments += "x".repeat(112);
    expect(sampler([first])?.chars).toBe(first.arguments.length);

    expect(sampler([
      first,
      { name: "read_file", arguments: "{}" },
    ])).toMatchObject({ count: 2, tool: "read_file" });
  });
});
