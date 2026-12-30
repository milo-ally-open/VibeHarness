import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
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

test("polling reloads configuration without native watches and recovers after callback errors", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-config-polling-"));
  tempDirs.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const config = join(root, "config");
  await Promise.all([workspace, home, config].map((dir) => mkdir(dir, { recursive: true })));
  let skills = 0, extensions = 0, mcp = 0, commands = 0;
  const watcher = createRuntimeConfigWatcher({
    workspaceRoot: workspace, homeDirectory: home, configDirectory: config,
    userExtensionRoot: join(root, "extensions"), debounceMs: 10,
    onMcpChange: async () => { mcp++; },
    onExtensionsChange: () => { extensions++; throw new Error("Extension reload failed"); },
    onSkillsChange: () => { skills++; if (skills === 1) throw new Error("Skill reload failed"); },
    onCommandsChange: () => { commands++; },
  }, { watchDirectory: () => undefined, pollingIntervalMs: 25 });
  try {
    const skill = join(workspace, ".agents", "skills", "review", "SKILL.md");
    await mkdir(join(workspace, ".agents", "skills", "review"), { recursive: true });
    await writeFile(skill, "first");
    await waitFor(() => skills >= 1);
    const beforeUpdate = skills;
    await writeFile(skill, "updated skill");
    await waitFor(() => skills > beforeUpdate);
    await mkdir(join(workspace, ".agents", "plugins", "example"), { recursive: true });
    await writeFile(join(workspace, ".agents", "plugins", "example", "mcp.json"), "{}");
    await waitFor(() => extensions > 0 && mcp > 0);
    await mkdir(join(workspace, ".vibeharness", "commands"), { recursive: true });
    await writeFile(join(workspace, ".vibeharness", "commands", "test.md"), "command");
    await waitFor(() => commands > 0);
  } finally {
    watcher.close();
  }
}, 15_000);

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

test("watches newly created .agents and .codex files and local plugin sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-agent-watch-"));
  tempDirs.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const config = join(root, "config");
  const plugin = join(workspace, "plugins", "helper");
  await Promise.all([workspace, home, config, plugin].map((dir) => mkdir(dir, { recursive: true })));
  let skills = 0, extensions = 0, mcp = 0;
  const watcher = createRuntimeConfigWatcher({
    workspaceRoot: workspace, homeDirectory: home, configDirectory: config,
    userExtensionRoot: join(root, "extensions"), pluginDirectories: () => [plugin],
    onMcpChange: async () => { mcp++; },
    onExtensionsChange: async () => { extensions++; },
    onSkillsChange: () => { skills++; }, debounceMs: 30,
  });
  try {
    const skillDir = join(workspace, ".agents", "skills", "review");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "first");
    await waitFor(() => skills > 0);
    const oldSkills = skills;
    await writeFile(join(skillDir, "SKILL.md"), "second");
    await waitFor(() => skills > oldSkills);
    const oldMcp = mcp;
    await mkdir(join(workspace, ".codex"));
    await writeFile(join(workspace, ".codex", "config.toml"), "[mcp_servers]");
    await waitFor(() => mcp > oldMcp);
    const oldExtensions = extensions;
    await writeFile(join(plugin, "mcp.json"), "{}");
    await waitFor(() => extensions > oldExtensions);
    const beforeDelete = skills;
    await rm(join(skillDir, "SKILL.md"));
    await waitFor(() => skills > beforeDelete);
  } finally {
    watcher.close();
  }
}, 15_000);

test("detects atomic replacement of the shared memory settings file", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-memory-settings-watch-"));
  tempDirs.push(root);
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  const config = join(root, "config");
  const configVibeHarness = join(config, "VibeHarness");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(home, { recursive: true }),
    mkdir(configVibeHarness, { recursive: true }),
  ]);

  let changes = 0;
  const watcher = createRuntimeConfigWatcher({
    workspaceRoot: workspace,
    homeDirectory: home,
    configDirectory: config,
    userExtensionRoot: join(root, "extensions"),
    onMcpChange: async () => {},
    onExtensionsChange: async () => {},
    onMemorySettingsChange: () => { changes += 1; },
    debounceMs: 10,
  }, { watchDirectory: () => undefined, pollingIntervalMs: 25 });

  try {
    const settingsPath = join(configVibeHarness, "memory.json");
    const firstTempPath = `${settingsPath}.first.tmp`;
    await writeFile(firstTempPath, JSON.stringify({ enabled: false, autoExtract: false }));
    await rename(firstTempPath, settingsPath);
    await waitFor(() => changes > 0);

    const beforeReplacement = changes;
    const replacementTempPath = `${settingsPath}.replacement.tmp`;
    await writeFile(replacementTempPath, JSON.stringify({ enabled: true, autoExtract: false }));
    await rename(replacementTempPath, settingsPath);
    await waitFor(() => changes > beforeReplacement);
  } finally {
    watcher.close();
  }
}, 15_000);
