import { existsSync, watch, type FSWatcher } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createPollingWatcher, IGNORED_ENTRY_NAMES } from "@vibeharness/agent";

export interface ConfigWatcherOptions {
  readonly workspaceRoot: string;
  readonly folders?: readonly string[];
  readonly homeDirectory: string;
  readonly configDirectory: string;
  readonly userExtensionRoot: string;
  readonly pluginDirectories?: () => readonly string[];
  readonly onMcpChange: () => Promise<void>;
  readonly onExtensionsChange: () => Promise<void>;
  readonly onSkillsChange?: () => Promise<void> | void;
  readonly onCommandsChange?: () => Promise<void> | void;
  readonly onMemorySettingsChange?: () => Promise<void> | void;
  readonly debounceMs?: number;
}

export interface ConfigWatcher {
  setFolders?(folders: readonly string[]): void;
  close(): void;
}

type ConfigSource = { path: string; kind: "mcp" | "extensions" | "skills" | "commands" | "memorySettings" };

function safeWatch(
  target: string,
  recursive: boolean,
  listener: (filename: string | null) => void,
  onError: () => void,
): FSWatcher | undefined {
  if (!existsSync(target)) return undefined;
  const start = (useRecursive: boolean): FSWatcher | undefined => {
    try {
      const watcher = watch(target, { recursive: useRecursive }, (_event, filename) => {
        listener(filename === null ? null : String(filename).replace(/\\/g, "/"));
      });
      watcher.on("error", () => {
        try { watcher.close(); } catch {}
        onError();
      });
      return watcher;
    } catch {
      return undefined;
    }
  };
  return start(recursive) ?? (recursive ? start(false) : undefined);
}

function matchesSegment(filename: string | null, segment: string): boolean {
  return filename === null || filename === segment || filename.startsWith(`${segment}/`);
}

function agentChanges(filename: string | null) {
  return {
    skills: filename === null || matchesSegment(filename, "skills"),
    extensions: filename === null || matchesSegment(filename, "plugins"),
    mcp: filename === null || matchesSegment(filename, "mcp.json"),
  };
}

/**
 * Watches global and workspace `.vibeharness` MCP, plugin, skill, and command
 * locations so manual or Agent edits become active without restarting.
 */
export function createRuntimeConfigWatcher(options: ConfigWatcherOptions, dependencies: {
  readonly watchDirectory?: typeof safeWatch;
  readonly pollingIntervalMs?: number;
} = {}): ConfigWatcher {
  const workspaceRoot = resolve(options.workspaceRoot);
  const homeDirectory = resolve(options.homeDirectory);
  const configDirectory = resolve(options.configDirectory);
  const userExtensionRoot = resolve(options.userExtensionRoot);
  let folderRoots = [...new Set((options.folders?.length ? options.folders : [workspaceRoot]).map((item) => resolve(item)))];
  const homeVhDir = join(homeDirectory, ".vibeharness");
  const homeSkillsDir = join(homeVhDir, "skills");
  const homeLearningDir = join(homeVhDir, "learning");
  const homeLearningSkillsDir = join(homeLearningDir, "skills");
  const configVhDir = join(configDirectory, "VibeHarness");
  const configCommandsDir = join(configVhDir, "commands");
  const debounceMs = options.debounceMs ?? 150;

  const watchers = new Map<string, FSWatcher>();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingMcp = false;
  let pendingExtensions = false;
  let pendingSkills = false;
  let pendingCommands = false;
  let pendingMemorySettings = false;
  let queue = Promise.resolve();

  const schedule = (changes: {
    readonly mcp?: boolean;
    readonly extensions?: boolean;
    readonly skills?: boolean;
    readonly commands?: boolean;
    readonly memorySettings?: boolean;
  }): void => {
    if (closed) return;
    if (changes.mcp) pendingMcp = true;
    if (changes.extensions) pendingExtensions = true;
    if (changes.skills) pendingSkills = true;
    if (changes.commands) pendingCommands = true;
    if (changes.memorySettings) pendingMemorySettings = true;
    if (!pendingMcp && !pendingExtensions && !pendingSkills && !pendingCommands && !pendingMemorySettings) return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (closed) return;
      const runMcp = pendingMcp;
      const runExtensions = pendingExtensions;
      const runSkills = pendingSkills;
      const runCommands = pendingCommands;
      const runMemorySettings = pendingMemorySettings;
      pendingMcp = false;
      pendingExtensions = false;
      pendingSkills = false;
      pendingCommands = false;
      pendingMemorySettings = false;
      queue = queue.then(async () => {
        if (closed) return;
        syncDirectoryWatchers();
        let extensionsReloaded = false;
        if (runExtensions) {
          extensionsReloaded = await Promise.resolve().then(() => options.onExtensionsChange()).then(() => true, () => false);
          syncDirectoryWatchers();
        }
        if ((runMcp || runExtensions) && !extensionsReloaded) {
          await Promise.resolve().then(() => options.onMcpChange()).catch(() => undefined);
        }
        if (runSkills || runExtensions) {
          await Promise.resolve().then(() => options.onSkillsChange?.()).catch(() => undefined);
        }
        if (runCommands || runExtensions) {
          await Promise.resolve().then(() => options.onCommandsChange?.()).catch(() => undefined);
        }
        if (runMemorySettings) {
          await Promise.resolve().then(() => options.onMemorySettingsChange?.()).catch(() => undefined);
        }
      }).catch(() => undefined);
    }, debounceMs);
    timer.unref?.();
  };

  const ensureWatcher = (
    key: string,
    dir: string,
    recursive: boolean,
    listener: (filename: string | null) => void,
  ): void => {
    if (closed) return;
    if (!existsSync(dir)) {
      const existing = watchers.get(key);
      if (existing) {
        watchers.delete(key);
        try { existing.close(); } catch {}
      }
      return;
    }
    if (watchers.has(key)) return;
    const w: FSWatcher | undefined = (dependencies.watchDirectory ?? safeWatch)(dir, recursive, listener, () => {
      if (watchers.get(key) === w) watchers.delete(key);
    });
    if (w) watchers.set(key, w);
  };

  const syncDirectoryWatchers = (): void => {
    const activeKeys = new Set<string>([
      "home-root",
      "home-agents",
      "home-codex",
      "home-vh",
      "home-skills",
      "home-learning",
      "home-learning-skills",
      "cfg-root",
      "cfg-vh",
      "cfg-commands",
      "user-ext",
    ]);
    for (const directory of options.pluginDirectories?.() ?? []) {
      const key = `plugin:${resolve(directory)}`;
      activeKeys.add(key);
      ensureWatcher(key, directory, true, () => schedule({ mcp: true, skills: true, extensions: true }));
    }
    for (let index = 0; index < folderRoots.length; index += 1) {
      const root = folderRoots[index]!;
      const agentsKey = `ws-agents:${root}`;
      const codexKey = `ws-codex:${root}`;
      activeKeys.add(agentsKey);
      activeKeys.add(codexKey);
      const vhDir = join(root, ".vibeharness");
      const extDir = join(vhDir, "extensions");
      const skillsDir = join(vhDir, "skills");
      const learningDir = join(vhDir, "learning");
      const learningSkillsDir = join(learningDir, "skills");
      const commandsDir = join(vhDir, "commands");
      const rootKey = `ws-root:${root}`;
      const vhKey = `ws-vh:${root}`;
      const extKey = `ws-ext:${root}`;
      const skillsKey = `ws-skills:${root}`;
      const learningKey = `ws-learning:${root}`;
      const learningSkillsKey = `ws-learning-skills:${root}`;
      const commandsKey = `ws-commands:${root}`;
      activeKeys.add(rootKey);
      activeKeys.add(vhKey);
      activeKeys.add(extKey);
      activeKeys.add(skillsKey);
      activeKeys.add(learningKey);
      activeKeys.add(learningSkillsKey);
      activeKeys.add(commandsKey);
      ensureWatcher(rootKey, root, false, (name) => {
        if (matchesSegment(name, ".agents")) {
          syncDirectoryWatchers();
          schedule({ mcp: true, extensions: true, skills: true });
        }
        if (matchesSegment(name, ".codex") || matchesSegment(name, ".mcp.json")) {
          syncDirectoryWatchers();
          schedule({ mcp: true });
        }
        if (matchesSegment(name, ".vibeharness")) {
          syncDirectoryWatchers();
          schedule({ mcp: true, extensions: true, skills: true, commands: true });
        }
      });
      ensureWatcher(agentsKey, join(root, ".agents"), true, (name) => {
        syncDirectoryWatchers();
        schedule(agentChanges(name));
      });
      ensureWatcher(codexKey, join(root, ".codex"), true, () => {
        schedule({ mcp: true });
      });
      ensureWatcher(vhKey, vhDir, false, (name) => {
        if (name === null || name === "mcp.json" || name.startsWith("mcp.json.")) {
          schedule({ mcp: true });
        }
        if (matchesSegment(name, "extensions")) {
          syncDirectoryWatchers();
          schedule({ extensions: true, skills: true, commands: true });
        }
        if (matchesSegment(name, "skills")) {
          syncDirectoryWatchers();
          schedule({ skills: true });
        }
        if (matchesSegment(name, "learning")) {
          syncDirectoryWatchers();
          schedule({ skills: true });
        }
        if (matchesSegment(name, "commands")) {
          syncDirectoryWatchers();
          schedule({ commands: true });
        }
      });
      ensureWatcher(extKey, extDir, true, () => {
        schedule({ extensions: true, skills: true, commands: true });
      });
      ensureWatcher(skillsKey, skillsDir, true, () => {
        schedule({ skills: true });
      });
      ensureWatcher(learningKey, learningDir, false, (name) => {
        if (matchesSegment(name, "skills")) {
          syncDirectoryWatchers();
          schedule({ skills: true });
        }
      });
      ensureWatcher(learningSkillsKey, learningSkillsDir, true, () => {
        schedule({ skills: true });
      });
      ensureWatcher(commandsKey, commandsDir, true, () => {
        schedule({ commands: true });
      });
    }
    for (const [key, w] of watchers) {
      if (!activeKeys.has(key)) {
        watchers.delete(key);
        try { w.close(); } catch {}
      }
    }

    ensureWatcher("home-root", homeDirectory, false, (name) => {
      if (matchesSegment(name, ".agents")) {
        syncDirectoryWatchers();
        schedule({ mcp: true, extensions: true, skills: true });
      }
      if (matchesSegment(name, ".codex") || matchesSegment(name, ".mcp.json")) {
        syncDirectoryWatchers();
        schedule({ mcp: true });
      }
      if (matchesSegment(name, ".vibeharness")) {
        syncDirectoryWatchers();
        schedule({ mcp: true, skills: true });
      }
    });
    ensureWatcher("home-agents", join(homeDirectory, ".agents"), true, (name) => {
      syncDirectoryWatchers();
      schedule(agentChanges(name));
    });
    ensureWatcher("home-codex", join(homeDirectory, ".codex"), true, () => {
      schedule({ mcp: true });
    });
    ensureWatcher("home-vh", homeVhDir, false, (name) => {
      if (name === null || name === "mcp.json" || name.startsWith("mcp.json.")) {
        schedule({ mcp: true });
      }
      if (matchesSegment(name, "skills")) {
        syncDirectoryWatchers();
        schedule({ skills: true });
      }
      if (matchesSegment(name, "learning")) {
        syncDirectoryWatchers();
        schedule({ skills: true });
      }
    });
    ensureWatcher("home-skills", homeSkillsDir, true, () => {
      schedule({ skills: true });
    });
    ensureWatcher("home-learning", homeLearningDir, false, (name) => {
      if (matchesSegment(name, "skills")) {
        syncDirectoryWatchers();
        schedule({ skills: true });
      }
    });
    ensureWatcher("home-learning-skills", homeLearningSkillsDir, true, () => {
      schedule({ skills: true });
    });

    ensureWatcher("cfg-root", configDirectory, false, (name) => {
      if (matchesSegment(name, "VibeHarness")) {
        syncDirectoryWatchers();
        schedule({ extensions: true, commands: true });
      }
    });
    ensureWatcher("cfg-vh", configVhDir, false, (name) => {
      if (name === null || name === "extensions-state.json" || name.startsWith("extensions-state.json.")) {
        schedule({ extensions: true });
      }
      if (matchesSegment(name, "extensions")) {
        syncDirectoryWatchers();
        schedule({ extensions: true });
      }
      if (matchesSegment(name, "commands")) {
        syncDirectoryWatchers();
        schedule({ commands: true });
      }
      if (name === null || name === "memory.json" || name.startsWith("memory.json.")) {
        schedule({ memorySettings: true });
      }
    });
    ensureWatcher("cfg-commands", configCommandsDir, true, () => {
      schedule({ commands: true });
    });
    ensureWatcher("user-ext", userExtensionRoot, true, () => {
      schedule({ extensions: true, skills: true, commands: true });
    });
  };

  syncDirectoryWatchers();

  const pollingSources = (): ConfigSource[] => {
    const sources: ConfigSource[] = [];
    const add = (root: string, path: string, kind: (typeof sources)[number]["kind"]): void => {
      sources.push({ path: resolve(root, path), kind });
    };
    for (const root of [...folderRoots, homeDirectory]) {
      add(root, ".agents/skills", "skills");
      add(root, ".agents/plugins", "extensions");
      add(root, ".agents/mcp.json", "mcp");
      add(root, ".codex/config.toml", "mcp");
      add(root, ".mcp.json", "mcp");
      add(root, ".vibeharness/mcp.json", "mcp");
      add(root, ".vibeharness/skills", "skills");
      add(root, ".vibeharness/learning/skills", "skills");
      add(root, ".vibeharness/extensions", "extensions");
      add(root, ".vibeharness/commands", "commands");
    }
    add(configDirectory, "VibeHarness/extensions-state.json", "extensions");
    add(configDirectory, "VibeHarness/memory.json", "memorySettings");
    add(configDirectory, "VibeHarness/extensions", "extensions");
    add(configDirectory, "VibeHarness/commands", "commands");
    sources.push({ path: userExtensionRoot, kind: "extensions" });
    for (const path of options.pluginDirectories?.() ?? []) sources.push({ path: resolve(path), kind: "extensions" });
    return sources;
  };
  // Native notifications may be lost on any platform, including after directory replacement.
  const polling = createPollingWatcher({
    roots: () => pollingSources().map((source) => source.path),
    ignoredNames: IGNORED_ENTRY_NAMES,
    intervalMs: dependencies.pollingIntervalMs ?? 3_000,
    onChange: (paths) => {
      const changes = new Set<"mcp" | "extensions" | "skills" | "commands" | "memorySettings">();
      for (const source of pollingSources()) {
        if (paths.some((path) => {
          const part = relative(source.path, path);
          return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`));
        })) changes.add(source.kind);
      }
      syncDirectoryWatchers();
      schedule({
        mcp: changes.has("mcp"), extensions: changes.has("extensions"),
        skills: changes.has("skills"), commands: changes.has("commands"),
        memorySettings: changes.has("memorySettings"),
      });
    },
  });

  return {
    setFolders(nextFolders) {
      if (closed) return;
      folderRoots = [...new Set((nextFolders.length ? nextFolders : [workspaceRoot]).map((item) => resolve(item)))];
      syncDirectoryWatchers();
    },
    close() {
      if (closed) return;
      closed = true;
      polling?.close();
      if (timer) clearTimeout(timer);
      timer = undefined;
      for (const w of watchers.values()) {
        try { w.close(); } catch {}
      }
      watchers.clear();
    },
  };
}
