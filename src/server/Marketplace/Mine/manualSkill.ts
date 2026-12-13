import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";

const skillIdPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

export class ManualSkillImportError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export async function importManualSkill(input: {
  readonly sourcePath: string;
  readonly skillsDirectory: string;
  readonly markerDirectory: string;
}): Promise<{ readonly id: string; readonly name: string }> {
  const source = resolve(input.sourcePath);
  const sourceInfo = await lstat(source).catch(() => undefined);
  if (!sourceInfo || sourceInfo.isSymbolicLink()) {
    throw new ManualSkillImportError("Choose an existing Skill directory or SKILL.md file.");
  }

  const sourceDirectory = sourceInfo.isDirectory() ? source : dirname(source);
  const skillFile = sourceInfo.isDirectory() ? join(source, "SKILL.md") : source;
  if (!sourceInfo.isDirectory() && basename(source).toLowerCase() !== "skill.md") {
    throw new ManualSkillImportError("Skill import expects a directory or its SKILL.md file.");
  }
  const skillInfo = await lstat(skillFile).catch(() => undefined);
  if (!skillInfo?.isFile() || skillInfo.isSymbolicLink()) {
    throw new ManualSkillImportError("The selected Skill must contain a regular SKILL.md file.");
  }

  const id = basename(sourceDirectory);
  if (!skillIdPattern.test(id) || id.includes("..")) {
    throw new ManualSkillImportError(
      "Skill folder name must be a safe id using letters, digits, dots, underscores, or hyphens.",
    );
  }
  const skillsDirectory = resolve(input.skillsDirectory);
  const target = join(skillsDirectory, id);
  const marker = join(resolve(input.markerDirectory), `skill-${id}.json`);
  if (await exists(target) || await exists(marker)) {
    throw new ManualSkillImportError(`Skill '${id}' already exists or is managed.`, 409);
  }

  if (sourceInfo.isDirectory()) await assertCopyableTree(sourceDirectory);
  const content = await readFile(skillFile, "utf8");
  const name = parseSkillName(content, id);
  await mkdir(dirname(target), { recursive: true });
  await mkdir(resolve(input.markerDirectory), { recursive: true });
  const stagingRoot = await mkdtemp(join(dirname(target), `.vibeharness-skill-import-${id}-`));
  const stagedSkill = join(stagingRoot, "skill");
  let activated = false;
  try {
    await mkdir(stagedSkill, { recursive: true });
    if (sourceInfo.isDirectory()) {
      await copySkillTree(sourceDirectory, stagedSkill);
    } else {
      await writeFile(join(stagedSkill, "SKILL.md"), content, {
        flag: "wx",
        mode: skillInfo.mode & 0o777,
      });
    }
    if (await exists(target) || await exists(marker)) {
      throw new ManualSkillImportError(`Skill '${id}' already exists or is managed.`, 409);
    }
    await rename(stagedSkill, target);
    activated = true;
    await writeMarker(marker, { id, type: "skill", source: "manual", installedAt: new Date().toISOString() });
    return { id, name };
  } catch (error) {
    if (activated) await rm(target, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

async function assertCopyableTree(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new ManualSkillImportError(`Skill contains a symbolic link: ${entry.name}`);
    }
    if (entry.isDirectory()) await assertCopyableTree(join(directory, entry.name));
  }
}

async function copySkillTree(source: string, destination: string): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name);
    const targetPath = join(destination, entry.name);
    if (entry.isSymbolicLink()) {
      throw new ManualSkillImportError(`Skill contains a symbolic link: ${entry.name}`);
    }
    if (entry.isDirectory()) {
      await mkdir(targetPath, { recursive: true });
      await copySkillTree(sourcePath, targetPath);
    } else if (entry.isFile()) {
      const info = await lstat(sourcePath);
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new ManualSkillImportError(`Skill entry is not a regular file: ${entry.name}`);
      }
      await writeFile(targetPath, await readFile(sourcePath), {
        flag: "wx",
        mode: info.mode & 0o777,
      });
    }
  }
}

async function writeMarker(path: string, marker: {
  readonly id: string;
  readonly type: "skill";
  readonly source: "manual";
  readonly installedAt: string;
}): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(marker, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function parseSkillName(content: string, fallback: string): string {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return fallback;
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return fallback;
  const nameLine = normalized.slice(4, end).split("\n")
    .find((line) => /^name\s*:/i.test(line));
  const name = nameLine?.slice(nameLine.indexOf(":") + 1).trim();
  return name ? name.slice(0, 160) : fallback;
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false);
}
