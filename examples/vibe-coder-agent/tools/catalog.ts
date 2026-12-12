import { createToolCatalog } from "@vibeharness/sdk";

/** Catalog implementation lives in the SDK; this file only binds the bundle's identity. */
export const toolCatalog = createToolCatalog({
  name: "@vibeharness/vibe-coder-agent.tool-catalog",
  version: "0.1.0",
});
