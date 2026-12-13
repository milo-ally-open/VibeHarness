import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ToolCatalogToken,
  type AgentRuntime,
} from "@vibeharness/sdk";
import {
  createWorkflowSeed,
  createWorkflowProfile,
  deleteWorkflowProfile,
  listWorkflowProfiles,
  readAgentArchitecture,
  readWorkflowDocument,
  renameWorkflowProfile,
  saveAgentArchitecture,
  saveWorkflowDocument,
  SubagentToolPolicyToken,
  WorkflowSessionToken,
  type WorkflowProfile,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import { z } from "zod";

export async function handleWorkflowRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly workspaceRoot: string;
  readonly runtime: AgentRuntime;
}): Promise<boolean> {
  const {
    method,
    pathname,
    searchParams,
    request,
    response,
    workspaceRoot,
    runtime,
  } = input;

  if (method === "GET" && pathname === "/api/architecture") {
    const architecture = await readAgentArchitecture(workspaceRoot);
    sendJson(response, 200, { architecture });
    return true;
  }
  if (method === "PUT" && pathname === "/api/architecture") {
    const body = await readJson(request);
    const architecture = await saveAgentArchitecture(body, workspaceRoot);
    sendJson(response, 200, { architecture });
    return true;
  }
  if (method === "GET" && pathname === "/api/workflow/selection") {
    const sessionId = searchParams.get("sessionId")?.trim();
    if (!sessionId || sessionId.length > 200) {
      sendJson(response, 400, { error: "Invalid session id." });
      return true;
    }
    const profile = await runtime.get(WorkflowSessionToken).selectedProfile(sessionId);
    sendJson(response, 200, { sessionId, profile });
    return true;
  }
  if (method === "POST" && pathname === "/api/workflow/selection") {
    const body = z.object({
      sessionId: z.string().trim().min(1).max(200),
      profile: z.string().regex(
        /^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/,
      ),
    }).parse(await readJson(request));
    const selected = await runtime.get(WorkflowSessionToken).selectProfile(
      body.sessionId,
      body.profile as WorkflowProfile,
    );
    if (!selected) {
      sendJson(response, 409, {
        error: "The workflow profile cannot change during an active run.",
      });
      return true;
    }
    sendJson(response, 200, { sessionId: body.sessionId, profile: body.profile });
    return true;
  }
  if (method === "GET" && pathname === "/api/workflow/profiles") {
    const profiles = await listWorkflowProfiles(workspaceRoot);
    sendJson(response, 200, { profiles });
    return true;
  }
  if (method === "GET" && pathname === "/api/workflow/tools") {
    const role = searchParams.get("role")?.trim() || "custom";
    if (role !== "root" && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(role)) {
      sendJson(response, 400, { error: "Invalid workflow role." });
      return true;
    }
    const catalog = runtime.get(ToolCatalogToken);
    let tools: string[];
    if (role === "root") {
      tools = [
        ...catalog.list("task"),
        ...catalog.list("meta"),
      ].map((tool) => tool.definition.name).sort();
    } else {
      const sessionId = `workflow-tool-list-${randomUUID()}`;
      const policy = runtime.get(SubagentToolPolicyToken);
      const available = catalog.list("task")
        .map((tool) => tool.definition.name);
      policy.begin(sessionId, role);
      tools = [...policy.allowedTools(sessionId, available) ?? []].sort();
      policy.finish(sessionId);
    }
    sendJson(response, 200, { role, tools });
    return true;
  }
  if (method === "GET" && pathname === "/api/workflow/roles") {
    const architecture = await readAgentArchitecture(workspaceRoot);
    const roles = architecture.roles.map(({
      id,
      name,
      instructions,
      maxTokens,
      maxToolCalls,
    }) => ({ id, name, instructions, maxTokens, maxToolCalls }));
    if (!roles.some((role) => role.id === "custom")) {
      const general = architecture.roles.find((role) => role.id === "general")
        ?? architecture.roles[0]!;
      roles.push({
        id: "custom",
        name: "自定义角色",
        instructions: "遵循当前工作流节点的角色指令，完成分配的任务并提交可验证结果。",
        maxTokens: general.maxTokens,
        maxToolCalls: general.maxToolCalls,
      });
    }
    sendJson(response, 200, { roles });
    return true;
  }
  if (method === "POST" && pathname === "/api/workflow/profiles") {
    const body = z.object({
      name: z.string().trim().min(1).max(80),
      cloneFrom: z.string().regex(
        /^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/,
      ).optional(),
    }).parse(await readJson(request));
    const result = await createWorkflowProfile(
      workspaceRoot,
      body.name,
      (body.cloneFrom as WorkflowProfile | undefined) ?? "standard",
    );
    sendJson(response, 201, result);
    return true;
  }
  if (method === "PATCH" && pathname === "/api/workflow/profiles") {
    const body = z.object({
      profile: z.string().regex(/^custom-[a-z0-9][a-z0-9-]{0,39}$/),
      name: z.string().trim().min(1).max(80),
    }).parse(await readJson(request));
    const document = await renameWorkflowProfile(
      workspaceRoot,
      body.profile as WorkflowProfile,
      body.name,
    );
    sendJson(response, 200, { profile: body.profile, document });
    return true;
  }
  if (method === "DELETE" && pathname === "/api/workflow/profiles") {
    const profile = searchParams.get("profile") ?? "";
    if (!/^custom-[a-z0-9][a-z0-9-]{0,39}$/.test(profile)) {
      sendJson(response, 400, {
        error: "Only custom workflow profiles can be deleted.",
      });
      return true;
    }
    const deleted = await deleteWorkflowProfile(
      workspaceRoot,
      profile as WorkflowProfile,
    );
    sendJson(response, deleted ? 200 : 404, { deleted });
    return true;
  }
  if (pathname === "/api/workflow") {
    const rawProfile = searchParams.get("profile") ?? "standard";
    if (!/^(standard|minimal|complex|custom-[a-z0-9][a-z0-9-]{0,39})$/.test(rawProfile)) {
      sendJson(response, 400, { error: "Invalid workflow profile." });
      return true;
    }
    const profile = rawProfile as WorkflowProfile;
    if (method === "GET") {
      const wantsSeed = searchParams.get("seed") === "true";
      if (wantsSeed && profile.startsWith("custom-")) {
        sendJson(response, 400, {
          error: "Custom workflow profiles do not have a built-in seed.",
        });
        return true;
      }
      const document = wantsSeed
        ? createWorkflowSeed(profile)
        : await readWorkflowDocument(workspaceRoot, profile);
      sendJson(response, 200, { profile, document });
      return true;
    }
    if (method === "PUT") {
      const document = await saveWorkflowDocument(
        await readJson(request),
        workspaceRoot,
        profile,
      );
      const applied = await runtime.get(WorkflowSessionToken).reloadProfile(profile);
      sendJson(response, 200, { profile, document, ...applied });
      return true;
    }
  }

  return false;
}
