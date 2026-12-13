import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePatch, planPatch, PatchError } from "./patch.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("parses file operations and applies CRLF update hunks in memory", async () => {
  const root = await createWorkspace();
  const protectedRoot = join(root, "protected");
  const target = join(root, "workspace", "source.ts");
  await writeFile(target, "const first = 1;\r\nconst second = 2;\r\n");
  const patch = `*** Begin Patch
*** Update File: source.ts
@@
 const first = 1;
-const second = 2;
+const second = 3;
*** End Patch
`;

  const plans = await planPatch(join(root, "workspace"), protectedRoot, patch);

  expect(plans).toHaveLength(1);
  expect(plans[0]?.after?.toString("utf8"))
    .toBe("const first = 1;\r\nconst second = 3;\r\n");
  expect(await readFile(target, "utf8")).toBe("const first = 1;\r\nconst second = 2;\r\n");
});

test("plans add, update, and delete operations without mutating the workspace", async () => {
  const root = await createWorkspace();
  const workspace = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  await writeFile(join(workspace, "remove.txt"), "remove me\n");
  await writeFile(join(workspace, "update.txt"), "new file\n");
  const patch = `*** Begin Patch
*** Add File: nested/new.txt
+new file
*** Update File: update.txt
@@
-new file
+updated file
*** Delete File: remove.txt
*** End Patch
`;

  const plans = await planPatch(workspace, protectedRoot, patch);

  expect(plans.map((plan) => plan.kind)).toEqual(["add", "update", "delete"]);
  expect(plans[0]?.after?.toString("utf8")).toBe("new file\n");
  expect(plans[1]?.after?.toString("utf8")).toBe("updated file\n");
  expect(await readFile(join(workspace, "remove.txt"), "utf8")).toBe("remove me\n");
});

test("rejects the full patch before any write when a later hunk fails", async () => {
  const root = await createWorkspace();
  const workspace = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const existing = join(workspace, "source.ts");
  await writeFile(existing, "actual line\n");
  const patch = `*** Begin Patch
*** Add File: new.txt
+created
*** Update File: source.ts
@@
-missing line
+replacement
*** End Patch
`;

  await expect(planPatch(workspace, protectedRoot, patch)).rejects.toBeInstanceOf(PatchError);
  expect(await readFile(existing, "utf8")).toBe("actual line\n");
  await expect(readFile(join(workspace, "new.txt"), "utf8")).rejects.toThrow();
});

test("rejects path escape, protected Agent paths, and unsafe update encodings", async () => {
  const root = await createWorkspace();
  const workspace = join(root, "workspace");
  const protectedRoot = join(workspace, ".agent");
  const protectedFile = join(protectedRoot, "agent.ts");
  const binaryFile = join(workspace, "binary.dat");
  await mkdir(protectedRoot);
  await writeFile(protectedFile, "protected\n");
  await writeFile(binaryFile, Buffer.from([0x61, 0x00, 0x62]));

  const outside = "*** Begin Patch\n*** Add File: ../escape.txt\n+x\n*** End Patch\n";
  const protectedPatch = "*** Begin Patch\n*** Delete File: .agent/agent.ts\n*** End Patch\n";
  const binaryPatch = "*** Begin Patch\n*** Update File: binary.dat\n@@\n-a\n+b\n*** End Patch\n";

  await expect(planPatch(workspace, protectedRoot, outside)).rejects.toThrow(/escapes/);
  await expect(planPatch(workspace, protectedRoot, protectedPatch)).rejects.toThrow(/protected/);
  await expect(planPatch(workspace, protectedRoot, binaryPatch)).rejects.toThrow(/binary/);
  expect(await readFile(protectedFile, "utf8")).toBe("protected\n");
});

test("rejects missing markers and duplicate file operations", () => {
  expect(() => parsePatch("*** Add File: file.txt\n+x")).toThrow(/begin marker/);
  const duplicate = `*** Begin Patch
*** Add File: file.txt
+one
*** Add File: file.txt
+two
*** End Patch
`;
  expect(() => parsePatch(duplicate)).toThrow(/duplicate file operation/);
});

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-patch-"));
  roots.push(root);
  await Promise.all([
    mkdir(join(root, "workspace")),
    mkdir(join(root, "protected")),
  ]);
  return root;
}
