import { createHash } from "node:crypto";
import type {
  Tool,
  ToolDefinition,
  ToolExecutionContext,
  ToolProgramCandidate,
} from "@vibeharness/sdk";
import { z } from "zod";
import type { McpToolCall, McpToolInfo } from "../../mcp/mcpTypes.js";

const MIN_TOOL_TIMEOUT_MS = 1_000;
const MAX_TOOL_TIMEOUT_MS = 300_000;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_PROPERTY_DESCRIPTION_LENGTH = 120;
const MAX_SCHEMA_DEPTH = 4;

export function mcpToolName(serverName: string, toolName: string): string {
  const safePart = (value: string): string => value
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18) || "tool";
  const digest = createHash("sha256")
    .update(`${serverName}\0${toolName}`)
    .digest("hex")
    .slice(0, 10);
  return `mcp__${safePart(serverName)}__${safePart(toolName)}_${digest}`;
}

export function clipMcpDescription(value: string, maximum = MAX_DESCRIPTION_LENGTH): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= maximum) return text;
  const firstSentence = text.match(/^.*?[.!?。！？](?:\s|$)/)?.[0]?.trim();
  const output = (firstSentence || text.slice(0, maximum - 1)).slice(0, maximum - 2).trimEnd();
  return `${output}…`;
}

export function sanitizeMcpSchema(
  schema: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> {
  if (!schema) return { type: "object", properties: {} };
  return sanitizeSchemaNode(schema, 0) as Readonly<Record<string, unknown>>;
}

function sanitizeSchemaNode(value: unknown, depth: number): unknown {
  if (!isRecord(value)) return value;
  if (depth >= MAX_SCHEMA_DEPTH) {
    return typeof value.type === "string" ? { type: value.type } : {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (["$schema", "$id", "$comment", "examples", "example", "deprecated"].includes(key)) {
      continue;
    }
    if (key === "description" && typeof item === "string") {
      result[key] = clipMcpDescription(item, MAX_PROPERTY_DESCRIPTION_LENGTH);
      continue;
    }
    if (key === "properties" && isRecord(item)) {
      result[key] = Object.fromEntries(
        Object.entries(item).map(([name, property]) => [
          name,
          sanitizeSchemaNode(property, depth + 1),
        ]),
      );
      continue;
    }
    if (["items", "additionalProperties", "not"].includes(key) && isRecord(item)) {
      result[key] = sanitizeSchemaNode(item, depth + 1);
      continue;
    }
    if (["oneOf", "anyOf", "allOf"].includes(key) && Array.isArray(item)) {
      result[key] = item.slice(0, 12).map((child) => sanitizeSchemaNode(child, depth + 1));
      continue;
    }
    result[key] = item;
  }
  return result;
}

export function createMcpTool(input: {
  readonly serverName: string;
  readonly tool: McpToolInfo;
  readonly timeoutMs: number;
  readonly call: McpToolCall;
}): Tool<unknown> {
  const { serverName, tool } = input;
  const name = mcpToolName(serverName, tool.name);
  let timeoutMs = input.timeoutMs;
  let version = 1;
  const toolId = `mcp:${serverName}:${tool.name}`;
  const definition: ToolDefinition<unknown> = {
    name,
    description: clipMcpDescription(
      tool.description || `MCP tool ${serverName}/${tool.name}`,
    ),
    inputSchema: z.unknown(),
    inputJsonSchema: sanitizeMcpSchema(tool.inputSchema),
    timeoutMs,
    ...(tool.annotations?.readOnlyHint === true
      ? { readOnly: true, parallelSafe: true }
      : {}),
  };
  return {
    id: toolId,
    definition,
    program: {
      describe: () => ({
        toolId,
        version: String(version),
        capabilities: ["set_timeout_ms"],
        constraints: [
          "The MCP server owns the remote tool implementation and input schema.",
          `Timeout must stay between ${MIN_TOOL_TIMEOUT_MS} and ${MAX_TOOL_TIMEOUT_MS} milliseconds.`,
        ],
      }),
      inspect: () => ({ serverName, remoteTool: tool.name, timeoutMs }),
      propose: (change) => {
        const requested = isRecord(change) ? change.timeoutMs : undefined;
        const candidateVersion = version + 1;
        return {
          toolId,
          baseVersion: String(version),
          candidateVersion: String(candidateVersion),
          state: { timeoutMs: requested },
        };
      },
      validate: (candidate) => {
        const requested = isRecord(candidate.state) ? candidate.state.timeoutMs : undefined;
        const valid = candidate.toolId === toolId
          && candidate.baseVersion === String(version)
          && typeof requested === "number"
          && Number.isInteger(requested)
          && requested >= MIN_TOOL_TIMEOUT_MS
          && requested <= MAX_TOOL_TIMEOUT_MS;
        return {
          valid,
          issues: valid ? [] : ["timeoutMs must be an integer in the supported range."],
        };
      },
    },
    commitCandidate: (candidate: ToolProgramCandidate) => {
      const state = candidate.state as { readonly timeoutMs?: unknown };
      if (typeof state.timeoutMs !== "number") throw new TypeError("Invalid MCP timeout candidate.");
      timeoutMs = state.timeoutMs;
      version += 1;
    },
    execute: async (args: unknown, context: ToolExecutionContext) => {
      if (!isRecord(args)) return { content: "MCP tool arguments must be an object.", isError: true };
      try {
        const result = await input.call(serverName, tool.name, args, {
          timeout: timeoutMs,
          ...(context.signal ? { signal: context.signal } : {}),
        });
        const text: string[] = [];
        const images: { mimeType: string; data: string }[] = [];
        for (const block of result.content ?? []) {
          if (block.type === "text" && typeof block.text === "string") text.push(block.text);
          else if (block.type === "image" && block.data && block.mimeType) {
            images.push({ mimeType: block.mimeType, data: block.data });
          } else if (block.type === "resource_link" && block.uri) {
            text.push(`${block.name ?? "resource"}: ${block.uri}`);
          } else if (block.type === "resource" && block.resource) {
            if (typeof block.resource.text === "string") text.push(block.resource.text);
            else if (block.resource.uri) text.push(block.resource.uri);
          }
        }
        if (text.length === 0 && result.structuredContent !== undefined) {
          text.push(JSON.stringify(result.structuredContent, null, 2));
        }
        return {
          content: text.join("\n") || (images.length ? "(image result)" : "(empty response)"),
          ...(images.length ? { images } : {}),
          ...(result.isError ? { isError: true } : {}),
        };
      } catch (error) {
        return {
          content: `MCP tool call failed: ${error instanceof Error ? error.message : String(error)}`,
          isError: true,
        };
      }
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
