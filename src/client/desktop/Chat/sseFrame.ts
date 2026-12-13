export interface SseFrame {
  readonly event: string;
  readonly data: string;
}

/** Parse one frame after the stream reader has removed its blank-line delimiter. */
export function parseSseFrame(frame: string): SseFrame | undefined {
  let event = "message";
  const data: string[] = [];

  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;

    const separator = line.indexOf(":");
    const field = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0
      ? ""
      : line.slice(separator + 1).replace(/^ /, "");

    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }

  if (data.length === 0) return undefined;
  return { event, data: data.join("\n") };
}
