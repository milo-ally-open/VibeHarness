import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importManualSkill } from "./manualSkill.js";
import { listManagedMarketplaceEntries } from "./managedEntries.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("manual Skill import stages the source, records ownership, and appears in mine", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-skill-"));
  roots.push(root);
  const source = join(root, "source", "review-helper");
  const skillsDirectory = join(root, "skills");
  const markerDirectory = join(root, "markers");
  await mkdir(join(source, "references"), { recursive: true });
  await writeFile(join(source, "SKILL.md"), "---\nname: Review Helper\ndescription: Review source.\n---\nInstructions");
  await writeFile(join(source, "references", "guide.md"), "Reference guide");

  const imported = await importManualSkill({
    sourcePath: source,
    skillsDirectory,
    markerDirectory,
  });
  expect(imported).toEqual({ id: "review-helper", name: "Review Helper" });
  expect(await readFile(join(skillsDirectory, "review-helper", "references", "guide.md"), "utf8"))
    .toBe("Reference guide");
  expect(JSON.parse(await readFile(join(markerDirectory, "skill-review-helper.json"), "utf8")))
    .toMatchObject({ id: "review-helper", type: "skill", source: "manual" });

  const entries = await listManagedMarketplaceEntries({
    markerDirectory,
    skillsDirectory,
    homeDirectory: root,
  });
  expect(entries).toContainEqual(expect.objectContaining({
    id: "review-helper",
    name: "Review Helper",
    source: "manual",
    installed: true,
    managed: true,
  }));
});

test("manual Skill import accepts SKILL.md and refuses collisions and symlink content", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-manual-skill-guards-"));
  roots.push(root);
  const sourceDirectory = join(root, "source", "single-skill");
  const skillsDirectory = join(root, "skills");
  const markerDirectory = join(root, "markers");
  await mkdir(sourceDirectory, { recursive: true });
  await writeFile(join(sourceDirectory, "SKILL.md"), "Skill body");

  await importManualSkill({
    sourcePath: join(sourceDirectory, "SKILL.md"),
    skillsDirectory,
    markerDirectory,
  });
  await expect(importManualSkill({
    sourcePath: sourceDirectory,
    skillsDirectory,
    markerDirectory,
  })).rejects.toThrow("already exists or is managed");

  const linkedDirectory = join(root, "source", "linked-skill");
  const outside = join(root, "outside.md");
  await mkdir(linkedDirectory, { recursive: true });
  await writeFile(join(linkedDirectory, "SKILL.md"), "Skill body");
  await writeFile(outside, "outside");
  try {
    await symlink(outside, join(linkedDirectory, "reference.md"));
  } catch {
    return;
  }
  await expect(importManualSkill({
    sourcePath: linkedDirectory,
    skillsDirectory,
    markerDirectory,
  })).rejects.toThrow("symbolic link");
  expect(await readFile(join(skillsDirectory, "single-skill", "SKILL.md"), "utf8")).toBe("Skill body");
});
