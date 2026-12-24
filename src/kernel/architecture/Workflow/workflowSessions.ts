import {
  createServiceToken,
  definePlugin,
  type ServiceToken,
} from "@vibeharness/sdk";
import { resolve } from "node:path";
import { z } from "zod";
import {
  SessionDirectoryToken,
  readPersistentWorkflowProfile,
  writePersistentWorkflowProfile,
} from "../../context/Sessions/sessions.js";
import {
  readWorkflowDocument,
  type WorkflowDocument,
  type WorkflowProfile,
} from "./workflowDocument.js";
import { WorkflowRuntime, WORKFLOW_ADMISSION_TOOLS } from "./workflowRuntime.js";

export interface WorkflowSessionService {
  get(sessionId: string): Promise<WorkflowRuntime>;
  admit(
    sessionId: string,
    input: Parameters<WorkflowRuntime["admit"]>[0],
  ): Promise<ReturnType<WorkflowRuntime["admit"]>>;
  selectedProfile(sessionId: string): Promise<WorkflowProfile>;
  selectProfile(sessionId: string, profile: WorkflowProfile): Promise<boolean>;
  reloadProfile(profile: WorkflowProfile): Promise<{
    readonly updatedSessions: number;
    readonly deferredSessions: number;
  }>;
  context(sessionId: string): Promise<string>;
  beforeToolCall(sessionId: string, tool: string): Promise<string | undefined>;
  linkSubagent(childSessionId: string, parentSessionId: string): () => void;
  isSubagentSession(sessionId: string): boolean;
}

export const WorkflowSessionToken: ServiceToken<WorkflowSessionService> = createServiceToken(
  "vibeharness.agent.workflow-sessions",
);

export const workflowSessions = definePlugin<{ workspaceRoot: string }>({
  name: "@vibeharness/agent.workflow-sessions",
  version: "0.1.0",
  configSchema: z.object({ workspaceRoot: z.string().trim().min(1) }),
  optionalInject: [SessionDirectoryToken],
  provides: [WorkflowSessionToken],
}, (context) => {
  const root = resolve(context.config.workspaceRoot);
  const sessionDirectory = context.has(SessionDirectoryToken)
    ? context.get(SessionDirectoryToken)
    : undefined;
  const sessions = new Map<string, Promise<WorkflowRuntime>>();
  const profiles = new Map<string, WorkflowProfile>();
  const pendingDocuments = new Map<WorkflowProfile, WorkflowDocument>();
  const mutationTails = new Map<string, Promise<void>>();
  const parentByChild = new Map<string, string>();
  const rootSessionId = (sessionId: string): string => {
    let current = sessionId;
    const seen = new Set<string>();
    while (parentByChild.has(current) && !seen.has(current)) {
      seen.add(current);
      current = parentByChild.get(current)!;
    }
    return current;
  };
  const exclusive = async <T>(sessionId: string, operation: () => Promise<T>): Promise<T> => {
    const previous = mutationTails.get(sessionId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
    const tail = previous.then(() => gate);
    mutationTails.set(sessionId, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (mutationTails.get(sessionId) === tail) mutationTails.delete(sessionId);
    }
  };
  const service: WorkflowSessionService = {
    get(sessionId) {
      const rootId = rootSessionId(sessionId);
      let workflow = sessions.get(rootId);
      if (!workflow) {
        workflow = (async () => {
          const persistedProfile = sessionDirectory
            ? await readPersistentWorkflowProfile(sessionDirectory, rootId)
            : undefined;
          const profile = profiles.get(rootId)
            ?? asWorkflowProfile(persistedProfile)
            ?? "standard";
          profiles.set(rootId, profile);
          const document = await readWorkflowDocument(root, profile);
          return new WorkflowRuntime(document);
        })();
        sessions.set(rootId, workflow);
        void workflow.catch(() => sessions.delete(rootId));
      }
      return workflow.then((instance) => {
        const profile = profiles.get(rootId);
        const pending = profile ? pendingDocuments.get(profile) : undefined;
        if (pending && !instance.active) instance.setDocument(pending);
        return instance;
      });
    },
    admit(sessionId, input) {
      const rootId = rootSessionId(sessionId);
      return exclusive(rootId, async () => (await service.get(rootId)).admit(input));
    },
    async selectedProfile(sessionId) {
      const rootId = rootSessionId(sessionId);
      await service.get(rootId);
      return profiles.get(rootId) ?? "standard";
    },
    async selectProfile(sessionId, profile) {
      const rootId = rootSessionId(sessionId);
      return exclusive(rootId, async () => {
        const document = await readWorkflowDocument(root, profile);
        const workflow = await service.get(rootId);
        if (workflow.active) return false;
        if (sessionDirectory) {
          await writePersistentWorkflowProfile(sessionDirectory, rootId, profile);
        }
        profiles.set(rootId, profile);
        pendingDocuments.set(profile, document);
        workflow.reset();
        return workflow.setDocument(document);
      });
    },
    async reloadProfile(profile) {
      const document = await readWorkflowDocument(root, profile);
      pendingDocuments.set(profile, document);
      let updatedSessions = 0;
      let deferredSessions = 0;
      for (const [rootId, workflow] of sessions) {
        if (profiles.get(rootId) !== profile) continue;
        const instance = await workflow;
        if (instance.active) {
          deferredSessions += 1;
          continue;
        }
        if (instance.setDocument(document)) updatedSessions += 1;
      }
      return { updatedSessions, deferredSessions };
    },
    async context(sessionId) {
      if (parentByChild.has(sessionId)) {
        return "You are a delegated child in an already admitted workflow. Follow your assigned role and scope; do not start a separate workflow.";
      }
      const workflow = await service.get(sessionId);
      if (workflow.needsAdmission) {
        return [
          "Workflow policy is active for this session.",
          "Before using any mutating or delegation tool, call admit to classify the task.",
          "Call admit with tier and taskShape. For T0 and T1, omit lanes entirely; T1 has one implicit lane. Only T2 takes an explicit lanes array, with non-overlapping owned paths.",
          "Read-only tools remain available before admission.",
        ].join(" ");
      }
      return workflow.frontier() ?? "The current workflow has no pending gates.";
    },
    async beforeToolCall(sessionId, tool) {
      const workflow = await service.get(sessionId);
      if (workflow.needsAdmission && WORKFLOW_ADMISSION_TOOLS.has(tool)) {
        return `Tool '${tool}' is locked until workflow admission. Call admit first.`;
      }
      return undefined;
    },
    linkSubagent(childSessionId, parentSessionId) {
      parentByChild.set(childSessionId, parentSessionId);
      return () => parentByChild.delete(childSessionId);
    },
    isSubagentSession(sessionId) {
      return parentByChild.has(sessionId);
    },
  };
  context.provide(WorkflowSessionToken, service);
  return () => {
    parentByChild.clear();
    profiles.clear();
    pendingDocuments.clear();
    sessions.clear();
    mutationTails.clear();
  };
});

function asWorkflowProfile(value: string | undefined): WorkflowProfile | undefined {
  if (!value || !/^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/.test(value)) {
    return undefined;
  }
  return value as WorkflowProfile;
}
