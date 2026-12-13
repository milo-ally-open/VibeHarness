export function pluginDetailRequestUrl(
  id: string,
  channel: "official" | "community",
): string {
  const query = new URLSearchParams({ type: "plugin", id });
  if (channel === "community") query.set("channel", channel);
  return "/api/marketplace/detail?" + query.toString();
}
