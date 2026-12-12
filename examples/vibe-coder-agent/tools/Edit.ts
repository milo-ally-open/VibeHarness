import { definePlugin } from "@vibeharness/system";
import { ToolCatalogToken, type ToolCatalog } from "@vibeharness/tool";
import { defineTool } from "@vibeharness/sdk";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

const configSchema = z.object({ workspaceRoot: z.string().min(1), protectedRoot: z.string().min(1) });

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function editablePath(root: string, protectedRoot: string, path: string): Promise<string> {
  const target = resolve(root, path);
  if (isAbsolute(path) || !within(root, target)) throw new Error("Path must stay inside the task workspace.");
  const actual = await realpath(target);
  if (!within(root, actual)) throw new Error("Resolved path escapes the task workspace.");
  if (within(await realpath(protectedRoot), actual)) throw new Error("Agent implementation files are protected.");
  return actual;
}

export const editPlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.edit",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const tool = defineTool({
    definition: {
      name: "edit",
      description: [
        "Replace one exact text occurrence in a task workspace file.",
        "Agent implementation files are excluded.",
      ].join(" "),
      inputSchema: z.object({
        path: z.string().min(1),
        oldText: z.string().min(1),
        newText: z.string(),
      }),
      permissions: ["workspace:edit"],
      taskWorkspace: true,
    },
    execute: async ({ path, oldText, newText }) => {
      const target = await editablePath(root, protectedRoot, path);
      const content = await readFile(target, "utf8");
      const first = content.indexOf(oldText);
      if (first < 0) throw new Error("The requested text was not found.");
      if (content.indexOf(oldText, first + oldText.length) >= 0) {
        throw new Error("The requested text occurs more than once; provide a more specific edit.");
      }
      await writeFile(target, content.slice(0, first) + newText + content.slice(first + oldText.length), "utf8");
      return { content: `Edited workspace file ${path}.` };
    },
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
