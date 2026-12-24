import { useState } from "react";
import { InlineMediaPreview, MediaPreview } from "./mediaPreview.js";
import { toolOutputMediaLinks, type MediaLink } from "./mediaLinks.js";
import type { ToolLifecycleEvent } from "./toolEvents.js";

/** Surface explicitly named QR resources; raw tool attachments stay in tool details. */
export function ToolResultMedia({ events }: {
  readonly events: readonly ToolLifecycleEvent[];
}) {
  const [media, setMedia] = useState<MediaLink>();
  const links = new Map<string, MediaLink>();
  for (const event of events) {
    if (event.type !== "tool_result" || typeof event.result !== "string") continue;
    for (const link of toolOutputMediaLinks(event.result)) links.set(link.url, link);
  }
  return <>
    {[...links.values()].map((link) => <InlineMediaPreview key={link.url} media={link} onEnlarge={setMedia} />)}
    {media && <MediaPreview media={media} onClose={() => setMedia(undefined)} />}
  </>;
}
