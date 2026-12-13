import { expect, test } from "bun:test";
import { loadTrajectoryToolCatalog } from "./toolCatalog.js";

test("trajectory tool catalog reads provider-ready definitions from the BFF", async () => {
  let requestedPath = "";
  const tools = await loadTrajectoryToolCatalog(undefined, async (input) => {
    requestedPath = String(input);
    return new Response(JSON.stringify({
      tools: [
        {
          name: "read",
          description: "Read workspace files.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
        { name: 7, description: "invalid", parameters: {} },
      ],
    }), { status: 200 });
  });
  expect(requestedPath).toBe("/api/tools/catalog");
  expect(tools).toHaveLength(1);
  expect(tools[0]).toMatchObject({ name: "read", parameters: { type: "object" } });
});

test("trajectory tool catalog reports BFF failures", async () => {
  await expect(loadTrajectoryToolCatalog(undefined, async () =>
    new Response("unavailable", { status: 503 }),
  )).rejects.toThrow("Tool catalog request failed (503).");
});
