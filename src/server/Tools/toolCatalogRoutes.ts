import type { ServerResponse } from "node:http";
import { ToolCatalogToken, type AgentRuntime } from "@vibeharness/sdk";
import { z } from "zod";
import { sendJson } from "../Http/module.js";

export function handleToolCatalogRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly response: ServerResponse;
  readonly runtime: AgentRuntime;
}): boolean {
  const { method, pathname, response, runtime } = input;
  if (method !== "GET" || pathname !== "/api/tools/catalog") return false;

  const catalog = runtime.get(ToolCatalogToken);
  const tools = [...catalog.list("task"), ...catalog.list("meta")].map((tool) => {
    let parameters: Readonly<Record<string, unknown>> = {};
    try {
      const schema = tool.definition.inputJsonSchema
        ?? z.toJSONSchema(tool.definition.inputSchema);
      parameters = schema as Readonly<Record<string, unknown>>;
    } catch {
      // Keep the catalog useful even when a custom schema cannot be represented as JSON Schema.
    }
    if (tool.definition.name === "ask_user") {
      const properties = parameters.properties;
      if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
        const modelProperties = { ...properties as Record<string, unknown> };
        delete modelProperties.callId;
        const required = Array.isArray(parameters.required)
          ? parameters.required.filter((field) => field !== "callId")
          : parameters.required;
        parameters = { ...parameters, properties: modelProperties, required };
      }
    }
    return {
      name: tool.definition.name,
      description: tool.definition.description,
      parameters,
    };
  });
  sendJson(response, 200, { tools });
  return true;
}
