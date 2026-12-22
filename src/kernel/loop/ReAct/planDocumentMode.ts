/** Plan mode may inspect context but never mutate the workspace. */
export function isPlanModeToolAllowed(tool: {
  readonly id: string;
  readonly definition: {
    readonly readOnly?: boolean;
  };
}): boolean {
  return tool.definition.readOnly === true && !tool.id.startsWith("mcp:");
}
