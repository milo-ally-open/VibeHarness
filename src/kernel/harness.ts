import {
  definePlugin,
  loadRuntimeBundle,
  ToolApprovalPolicyToken,
  ToolCatalogToken,
  type AgentRuntime,
  type LoadRuntimeBundleOptions,
  type ToolApprovalRequest,
} from "@vibeharness/sdk";
import {
  subagentRunnerPlugin,
  type SubagentProgressEvent,
} from "./subagents/module.js";
import { access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntimeManifest } from "./manifest.js";
import {
  AnthropicModelToken,
  DeepSeekModelToken,
  GoogleModelToken,
  OpenAISubscriptionModelToken,
  type AnthropicModelProvider,
  type ChatGPTPlanModelProvider,
  type DeepSeekModelProvider,
  type GoogleModelProvider,
} from "./providers/module.js";
import {
  askUserInteractionPlugin,
  type AskUserInteraction,
} from "./tools/AskUserTool/askUserTool.js";
import {
  ExtensionHost,
  ExtensionSkillRootsToken,
  type ExtensionHostOptions,
  type ExtensionRoot,
} from "./extensions/module.js";
import {
  SessionAccessPolicyToken,
  WorkspaceFolderRegistryToken,
  type WorkspaceFolderEntry,
  type WorkspaceFolderInput,
} from "./workspace/module.js";

export interface AgentHarnessOptions {
  readonly manifestPath?: string;
  readonly folders?: readonly WorkspaceFolderInput[];
  readonly learningEnabled?: boolean;
  readonly memorySettings?: { readonly enabled: boolean; readonly autoExtract: boolean };
  readonly builtinSkillsDirectory?: string;
  readonly extensionRoots?: readonly ExtensionRoot[];
  readonly extensionStorageRoot?: ExtensionHostOptions["storageRoot"];
  readonly extensionStatePath?: ExtensionHostOptions["statePath"];
  readonly sessionDirectory?: string;
  readonly watch?: boolean;
  readonly approveTool?: (request: ToolApprovalRequest) => Promise<boolean>;
  readonly isFullAccessSession?: (sessionId: string) => boolean | Promise<boolean>;
  readonly requestUserInput?: AskUserInteraction["request"];
  readonly linkSubagentSession?: (
    childSessionId: string,
    parentSessionId: string,
    controller: AbortController,
  ) => () => void;
  readonly onSubagentProgress?: (event: SubagentProgressEvent) => void;
  readonly runtime?: LoadRuntimeBundleOptions["runtime"];
  readonly reload?: LoadRuntimeBundleOptions["reload"];
}

export interface AgentHarness {
  readonly runtime: AgentRuntime;
  readonly openAI: ChatGPTPlanModelProvider;
  readonly deepSeek: DeepSeekModelProvider;
  readonly anthropic: AnthropicModelProvider;
  readonly google: GoogleModelProvider;
  readonly builtinSkillsDirectory: string;
  readonly extensions: ExtensionHost;
  setWorkspaceFolders(folders: readonly WorkspaceFolderInput[]): readonly WorkspaceFolderEntry[];
  dispose(): Promise<void>;
}

function approvalPlugin(approveTool: AgentHarnessOptions["approveTool"]) {
  return definePlugin({
    name: "@vibeharness/agent.host-approval",
    version: "0.1.0",
    inject: [ToolCatalogToken],
    provides: [ToolApprovalPolicyToken],
  }, (context) => {
    const catalog = context.get(ToolCatalogToken);
    context.provide(ToolApprovalPolicyToken, {
      async decide(request) {
        // Read-only is a property of the registered tool contract, not an ever-growing
        // name allowlist. Query on each call so tools registered later by extensions work too.
        // MCP annotations are remote hints, so they remain subject to the host's approval mode.
        const registeredTool = [...catalog.list("task"), ...catalog.list("meta")]
          .find((tool) => tool.definition.name === request.tool);
        if (registeredTool?.definition.readOnly && !registeredTool.id.startsWith("mcp:")) {
          return "allow";
        }
        // Admission updates the Agent's workflow gate, not workspace or system state.
        if (request.tool === "admit") return "allow";
        if (request.tool === "git") {
          const action = (request.arguments as { action?: unknown } | undefined)?.action;
          if (["repos", "status", "diff", "log", "branches"].includes(String(action))) return "allow";
        }
        if (!approveTool) return "deny";
        return (await approveTool(request)) ? "allow" : "deny";
      },
    });
  });
}

export async function createAgentHarness(options: AgentHarnessOptions = {}): Promise<AgentHarness> {
  const manifestPath = options.manifestPath === undefined
    ? await findManifestPath(dirname(fileURLToPath(import.meta.url)))
    : resolve(options.manifestPath);
  const marketplaceDirectory = process.env.VIBEHARNESS_MARKETPLACE_DIR;
  const builtinSkillsDirectory = options.builtinSkillsDirectory
    ?? process.env.VIBEHARNESS_BUILTIN_SKILLS_DIR
    ?? (marketplaceDirectory
      ? join(marketplaceDirectory, "builtin-skills")
      : resolve(dirname(manifestPath), "../../resources/marketplace/builtin-skills"));
  const runtimeManifest = await createRuntimeManifest(manifestPath, {
    ...(options.folders?.length ? {
      "@vibeharness/agent.workspace-folder-registry": { folders: options.folders },
    } : {}),
    ...(options.learningEnabled === undefined ? {} : {
      "@vibeharness/agent.learning": { enabled: options.learningEnabled },
    }),
    ...(options.memorySettings === undefined ? {} : {
      "@vibeharness/agent.memory-settings": options.memorySettings,
    }),
    ...(options.sessionDirectory === undefined ? {} : {
      "@vibeharness/agent.sessions": { directory: options.sessionDirectory },
    }),
    "@vibeharness/agent.workspace-instructions": { builtinSkillsDirectory },
    "@vibeharness/agent.read": { builtinSkillsDirectory },
    "@vibeharness/agent.read-many": { builtinSkillsDirectory },
  });
  let bundle: Awaited<ReturnType<typeof loadRuntimeBundle>> | undefined;
  try {
    bundle = await loadRuntimeBundle(runtimeManifest.path, {
      bundleRoot: dirname(manifestPath),
      ...(options.watch === undefined ? {} : { watch: options.watch }),
      ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
      ...(options.reload === undefined ? {} : { reload: options.reload }),
    });
    await bundle.runtime.addPlugin(subagentRunnerPlugin(bundle.runtime, {
      ...(options.linkSubagentSession === undefined ? {} : { linkSession: options.linkSubagentSession }),
      ...(options.onSubagentProgress === undefined ? {} : { onProgress: options.onSubagentProgress }),
    }));
    await bundle.runtime.addPlugin(approvalPlugin(options.approveTool));
    if (options.isFullAccessSession) {
      const isFullAccess = options.isFullAccessSession;
      await bundle.runtime.addPlugin(definePlugin({
        name: "@vibeharness/agent.session-access-policy",
        version: "0.1.0",
        provides: [SessionAccessPolicyToken],
      }, (context) => {
        context.provide(SessionAccessPolicyToken, { isFullAccess });
      }));
    }
    await bundle.runtime.addPlugin(askUserInteractionPlugin(
      options.requestUserInput ?? (async () => {
        throw new Error("The host does not provide an interactive user-input channel.");
      }),
    ));
    let resolveExtensionSkillRoots: () => readonly string[] = () => [];
    await bundle.runtime.addPlugin(definePlugin({
      name: "@vibeharness/agent.extension-skill-roots",
      version: "0.1.0",
      provides: [ExtensionSkillRootsToken],
    }, (context) => {
      context.provide(ExtensionSkillRootsToken, () => resolveExtensionSkillRoots());
    }));
    const extensions = new ExtensionHost(
      bundle.runtime,
      options.extensionRoots ?? [],
      {
        ...(options.extensionStorageRoot === undefined ? {} : { storageRoot: options.extensionStorageRoot }),
        ...(options.extensionStatePath === undefined ? {} : { statePath: options.extensionStatePath }),
      },
    );
    resolveExtensionSkillRoots = () => extensions.activePluginPaths();
    await extensions.discover();
    return {
      runtime: bundle.runtime,
      openAI: bundle.runtime.get(OpenAISubscriptionModelToken),
      deepSeek: bundle.runtime.get(DeepSeekModelToken),
      anthropic: bundle.runtime.get(AnthropicModelToken),
      google: bundle.runtime.get(GoogleModelToken),
      builtinSkillsDirectory,
      extensions,
      setWorkspaceFolders(folders) {
        return bundle!.runtime.get(WorkspaceFolderRegistryToken).setFolders(folders);
      },
      async dispose() {
        try {
          await extensions.dispose();
          await bundle!.dispose();
        } finally {
          await runtimeManifest.cleanup();
        }
      },
    };
  } catch (error) {
    try {
      await bundle?.dispose();
    } finally {
      await runtimeManifest.cleanup();
    }
    throw error;
  }
}

async function findManifestPath(moduleDirectory: string): Promise<string> {
  const candidates = [
    resolve(moduleDirectory, "vibeharness.agent.json"),
    resolve(moduleDirectory, "../vibeharness.agent.json"),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
  }
  throw new Error(`Could not find vibeharness.agent.json from ${moduleDirectory}.`);
}

