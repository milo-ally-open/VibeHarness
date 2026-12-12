import { definePlugin } from "@vibeharness/system";
import { ToolCatalogToken, type ToolCatalog } from "@vibeharness/tool";
import { defineTool } from "@vibeharness/sdk";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

const configSchema = z.object({ workspaceRoot: z.string().min(1), protectedRoot: z.string().min(1) });

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function writePath(root: string, protectedRoot: string, path: string): Promise<string> {
  const target = resolve(root, path);
  if (!path.trim() || isAbsolute(path) || !within(root, target)) {
    throw new Error("Path must stay inside the task workspace.");
  }
  let actual: string;
  try { actual = await realpath(target); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    let parentPath = dirname(target);
    let canonicalParent: string;
    while (true) {
      try { canonicalParent = await realpath(parentPath); break; }
      catch (parentError) {
        if (
          !(parentError instanceof Error &&
            "code" in parentError &&
            parentError.code === "ENOENT")
        ) {
          throw parentError;
        }
        const next = dirname(parentPath);
        if (next === parentPath) throw parentError;
        parentPath = next;
      }
    }
    actual = resolve(canonicalParent, relative(parentPath, target));
  }
  if (!within(root, actual)) throw new Error("Resolved path escapes the task workspace.");
  if (within(await realpath(protectedRoot), actual)) throw new Error("Agent implementation files are protected.");
  return target;
}

export const writePlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.write",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const tool = defineTool({
    definition: {
      name: "write",
      description: "Create or replace a UTF-8 file in the task workspace. Agent implementation files are excluded.",
      inputSchema: z.object({ path: z.string().min(1), content: z.string() }),
      permissions: ["workspace:write"],
      taskWorkspace: true,
    },
    execute: async ({ path, content }) => {
      const target = await writePath(root, protectedRoot, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
      return { content: `Wrote workspace file ${path}.` };
    },
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
