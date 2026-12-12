import {
  definePlugin,
  loadRuntimeBundle,
  ToolApprovalPolicyToken,
  type AgentRuntime,
  type LoadRuntimeBundleOptions,
  type ToolApprovalRequest,
} from "@vibeharness/sdk";
import { subagentRunnerPlugin } from "./Subagents.js";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OpenAISubscriptionModelToken,
  type ChatGPTPlanModelProvider,
} from "./providers/OpenAISubscription.js";

export interface AgentHarnessOptions {
  readonly manifestPath?: string;
  readonly watch?: boolean;
  readonly approveTool?: (request: ToolApprovalRequest) => Promise<boolean>;
  readonly linkSubagentSession?: (childSessionId: string, parentSessionId: string) => () => void;
  readonly runtime?: LoadRuntimeBundleOptions["runtime"];
  readonly reload?: LoadRuntimeBundleOptions["reload"];
}

export interface AgentHarness {
  readonly runtime: AgentRuntime;
  readonly openAI: ChatGPTPlanModelProvider;
  dispose(): Promise<void>;
}

function approvalPlugin(approveTool: AgentHarnessOptions["approveTool"]) {
  return definePlugin({
    name: "@vibeharness/agent.host-approval",
    version: "0.1.0",
    provides: [ToolApprovalPolicyToken],
  }, (context) => {
    context.provide(ToolApprovalPolicyToken, {
      async decide(request) {
        if (["read", "calculate", "spec"].includes(request.tool)) return "allow";
        if (!approveTool) return "deny";
        return (await approveTool(request)) ? "allow" : "deny";
      },
    });
  });
}

export async function createAgentHarness(options: AgentHarnessOptions = {}): Promise<AgentHarness> {
  const manifestPath = resolve(
    options.manifestPath
      ?? resolve(dirname(fileURLToPath(import.meta.url)), "../vibeharness.agent.json"),
  );
  const bundle = await loadRuntimeBundle(manifestPath, {
    ...(options.watch === undefined ? {} : { watch: options.watch }),
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
    ...(options.reload === undefined ? {} : { reload: options.reload }),
  });
  await bundle.runtime.addPlugin(subagentRunnerPlugin(bundle.runtime, {
    ...(options.linkSubagentSession === undefined ? {} : { linkSession: options.linkSubagentSession }),
  }));
  await bundle.runtime.addPlugin(approvalPlugin(options.approveTool));
  return {
    runtime: bundle.runtime,
    openAI: bundle.runtime.get(OpenAISubscriptionModelToken),
    dispose: () => bundle.dispose(),
  };
}

