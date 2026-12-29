import { expect, test } from "bun:test";
import type { ModelProvider } from "@vibeharness/sdk";
import { ModelVisionCache } from "./modelVision.js";

test("coalesces concurrent lookups and refreshes changed capabilities", async () => {
  let time = 0;
  let calls = 0;
  let vision = true;
  const provider: ModelProvider = {
    id: "test",
    async listModels() { return []; },
    async resolveModel(id) { calls++; return { id, displayName: id, provider: "test", vision }; },
    async *generate() { yield { type: "done" }; },
  };
  const cache = new ModelVisionCache(() => time);
  expect(await Promise.all([cache.supports(provider, "model"), cache.supports(provider, "model")]))
    .toEqual([true, true]);
  expect(calls).toBe(1);
  vision = false;
  time = 30_001;
  expect(await cache.supports(provider, "model")).toBe(false);
  expect(calls).toBe(2);
});

test("retries failed lookups without caching the failure", async () => {
  let calls = 0;
  const provider: ModelProvider = {
    id: "test",
    async listModels() { return []; },
    async resolveModel(id) {
      if (++calls === 1) throw new Error("temporary failure");
      return { id, displayName: id, provider: "test", vision: true };
    },
    async *generate() { yield { type: "done" }; },
  };
  const cache = new ModelVisionCache();
  expect(await cache.supports(provider, "model")).toBe(false);
  expect(await cache.supports(provider, "model")).toBe(true);
});
