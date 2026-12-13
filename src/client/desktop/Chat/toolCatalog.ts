export type TrajectoryToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

export async function loadTrajectoryToolCatalog(
  signal?: AbortSignal,
  request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
): Promise<readonly TrajectoryToolDefinition[]> {
  const response = await request("/api/tools/catalog", {
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`Tool catalog request failed (${response.status}).`);
  const body = await response.json() as { tools?: unknown };
  if (!Array.isArray(body.tools)) return [];
  return body.tools.filter(isToolDefinition);
}

function isToolDefinition(value: unknown): value is TrajectoryToolDefinition {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.name === "string"
    && typeof item.description === "string"
    && typeof item.parameters === "object"
    && item.parameters !== null;
}
