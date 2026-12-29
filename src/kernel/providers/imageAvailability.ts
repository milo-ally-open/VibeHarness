/** Tell the model when a previous image could not be sent to this provider. */
export function withUnavailableImages(text: string, count: number): string {
  if (count === 0) return text;
  const notice = `[${count} image attachment${count === 1 ? " was" : "s were"} omitted because this model does not support image input.]`;
  return text ? `${text}\n\n${notice}` : notice;
}
