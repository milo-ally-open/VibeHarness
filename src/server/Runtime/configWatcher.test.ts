import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeConfigWatcher } from "./configWatcher.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for file watcher callback`);
}

test("runtime config watcher hot-reloads workspace skills, distilled learning skills, user skills, and commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-config-watcher-"));
  tempDirs.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const config = join(root, "config");
  const userExt = join(root, "extensions");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(home, { recursive: true }),
    mkdir(config, { recursive: true }),
    mkdir(userExt, { recursive: true }),
  ]);

  let skillChanges = 0;
  let commandChanges = 0;
  const watcher = createRuntimeConfigWatcher({
    workspaceRoot: workspace,
    homeDirectory: home,
    configDirectory: config,
    userExtensionRoot: userExt,
    onMcpChange: async () => {},
    onExtensionsChange: async () => {},
    onSkillsChange: () => {
      skillChanges += 1;
    },
    onCommandsChange: () => {
      commandChanges += 1;
    },
    debounceMs: 30,
  });

  try {
    const distilledDir = join(workspace, ".vibeharness", "learning", "skills", "local-video-access");
    await mkdir(distilledDir, { recursive: true });
    await writeFile(
      join(distilledDir, "SKILL.md"),
      "---\nname: local-video-access\ndescription: Inspect local video files\n---\nSteps",
    );
    await waitFor(() => skillChanges >= 1);

    const beforeAuthored = skillChanges;
    const authoredDir = join(workspace, ".vibeharness", "skills", "manual-ws-skill");
    await mkdir(authoredDir, { recursive: true });
    await writeFile(
      join(authoredDir, "SKILL.md"),
      "---\nname: manual-ws-skill\ndescription: Workspace skill\n---\nBody",
    );
    await waitFor(() => skillChanges > beforeAuthored);

    const beforeUser = skillChanges;
    const userSkillDir = join(home, ".vibeharness", "skills", "manual-user-skill");
    await mkdir(userSkillDir, { recursive: true });
    await writeFile(
      join(userSkillDir, "SKILL.md"),
      "---\nname: manual-user-skill\ndescription: User skill\n---\nBody",
    );
    await waitFor(() => skillChanges > beforeUser);

    const beforeCmd = commandChanges;
    const cmdDir = join(workspace, ".vibeharness", "commands");
    await mkdir(cmdDir, { recursive: true });
    await writeFile(join(cmdDir, "quick-check.md"), "---\ndescription: Run check\n---\nCheck things");
    await waitFor(() => commandChanges > beforeCmd);
  } finally {
    watcher.close();
  }
}, 15_000);
