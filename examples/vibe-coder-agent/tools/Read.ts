import { definePlugin } from "@vibeharness/system";
import { ToolCatalogToken, type ToolCatalog } from "@vibeharness/tool";
import { defineTool } from "@vibeharness/sdk";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

const configSchema = z.object({ workspaceRoot: z.string().min(1), protectedRoot: z.string().min(1) });

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function readPath(root: string, protectedRoot: string, path: string): Promise<string> {
  const target = resolve(root, path);
  if (isAbsolute(path) || !within(root, target)) throw new Error("Path must stay inside the task workspace.");
  const actual = await realpath(target);
  if (!within(root, actual)) throw new Error("Resolved path escapes the task workspace.");
  if (within(await realpath(protectedRoot), actual)) throw new Error("Agent implementation files are protected.");
  return actual;
}

export const readPlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.read",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const tool = defineTool({
    definition: {
      name: "read",
      description: "Read a UTF-8 file from the task workspace. Agent implementation files are excluded.",
      inputSchema: z.object({ path: z.string().min(1) }),
      permissions: ["workspace:read"],
      taskWorkspace: true,
    },
    execute: async ({ path }) => ({
      content: await readFile(await readPath(root, protectedRoot, path), "utf8"),
    }),
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
