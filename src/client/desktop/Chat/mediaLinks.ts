export type MediaLink = { readonly url: string; readonly kind: "image" | "qr" | "audio" | "video" };

/** Source links always navigate to the source, even when their URL is a media file. */
export function isOriginalLinkLabel(label: string): boolean {
  return /\b(?:open\s+)?original\s+(?:link|url|source)\b|原始链接|原始連結|打开原链接|開啟原連結/i.test(label);
}

export function isQrLabel(label: string): boolean {
  return /二维码|二維碼|\bqr\s*code\b/i.test(label);
}

/** Ordinary links and product thumbnails are not requests to display media. */
export function isMediaPreviewLabel(label: string): boolean {
  if (isOriginalLinkLabel(label)) return false;
  return isQrLabel(label) || /(?:预览|預覽|播放|展示|显示|顯示)\s*(?:图片|圖像|图像|圖片|音频|音頻|视频|視頻)|\b(?:preview|play|show|display)\s+(?:image|audio|video)\b/i.test(label);
}

/** Only web URLs may be opened from a generated link. */
export function classifyMediaLink(href: string, label: string): MediaLink | undefined {
  if (isOriginalLinkLabel(label)) return undefined;
  let url: URL;
  try { url = new URL(href); } catch { return undefined; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined;
  if (/\.(png|jpe?g|webp|gif)$/i.test(url.pathname)) return { url: url.href, kind: "image" };
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(url.pathname)) return { url: url.href, kind: "audio" };
  if (/\.(mp4|webm|mov|m4v)$/i.test(url.pathname)) return { url: url.href, kind: "video" };
  if (isQrLabel(label)) return { url: url.href, kind: "qr" };
  if (isMediaPreviewLabel(label)) {
    if (/音频|音頻|\baudio\b/i.test(label)) return { url: url.href, kind: "audio" };
    if (/视频|視頻|\bvideo\b/i.test(label)) return { url: url.href, kind: "video" };
    if (/图片|圖片|图像|圖像|\bimage\b/i.test(label)) return { url: url.href, kind: "image" };
  }
  return undefined;
}

export function safeImageSource(src: string): string | undefined {
  if (/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(src)) return src;
  try {
    const url = new URL(src);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.href : undefined;
  } catch { return undefined; }
}

/** Only explicitly requested previews are promoted from tool text into the conversation. */
export function toolOutputMediaLinks(output: string): MediaLink[] {
  const links = new Map<string, MediaLink>();
  for (const line of output.split("\n")) {
    for (const match of line.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
      const href = match[0].replace(/[),}\]]+$/u, "");
      const prefix = line.slice(Math.max(0, (match.index ?? 0) - 60), match.index);
      const label = prefix.match(/(二维码|二維碼|qr[ _-]?code|(?:preview|play|show|display)[ _-]?(?:image|audio|video)|(?:预览|預覽|播放|展示|显示|顯示)(?:图片|圖片|图像|音频|音頻|视频|視頻))(?:[ _-]?(?:url|link)|链接|地址)?[\s"'=:：]*$/i)?.[1];
      if (!label) continue;
      const normalized = label.replace(/qr[ _-]?code/i, "qr code").replace(/^(preview|play|show|display)[ _-]?(image|audio|video)$/i, "$1 $2");
      const media = classifyMediaLink(href, normalized);
      if (media) links.set(media.url, media);
    }
  }
  return [...links.values()];
}
