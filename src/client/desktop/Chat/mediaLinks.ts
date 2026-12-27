export type MediaLink = { readonly url: string; readonly kind: "image" | "qr" | "audio" | "video" };

/** Source links always navigate to the source, even when their URL is a media file. */
export function isOriginalLinkLabel(label: string): boolean {
  return /\b(?:open\s+)?original\s+(?:link|url|source)\b|原始链接|原始連結|打开原链接|開啟原連結|元のリンク|元リンク|원래 링크/i.test(label);
}

export function isQrLabel(label: string): boolean {
  return /二维码|二維碼|\bqr\s*code\b|qr\s*コード|qr\s*코드/i.test(label);
}

/** Prefer the actual QR image when a reply also links to the same payment page. */
export function preferredQrUrls(content: string): ReadonlySet<string> {
  const choices = new Map<string, { url: string; priority: number }>();
  for (const match of content.matchAll(/(!?)\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi)) {
    const [, image, label, url] = match;
    if (!label || !url || !isQrLabel(label) || isOriginalLinkLabel(label)) continue;
    const key = label.toLowerCase().replace(/^(?:打开|開啟|显示|顯示|预览|預覽|open\s+|show\s+|preview\s+)/i, "")
      .replace(/付款|支付|付款用|支付用/g, "").trim();
    const priority = image || /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i.test(url) ? 1 : 0;
    if (!choices.has(key) || priority > choices.get(key)!.priority) choices.set(key, { url, priority });
  }
  return new Set([...choices.values()].map(({ url }) => url));
}

/** Ordinary links and product thumbnails are not requests to display media. */
export function isMediaPreviewLabel(label: string): boolean {
  if (isOriginalLinkLabel(label)) return false;
  return isQrLabel(label) || /(?:预览|預覽|播放|展示|显示|顯示)\s*(?:图片|圖像|图像|圖片|音频|音頻|视频|視頻)|(?:プレビュー|再生|表示)\s*(?:画像|音声|動画)|(?:미리\s*보기|재생|표시)\s*(?:이미지|오디오|동영상)|\b(?:preview|play|show|display)\s+(?:image|audio|video)\b/i.test(label);
}

/** Only web URLs may be opened from a generated link. */
export function classifyMediaLink(href: string, label: string): MediaLink | undefined {
  if (isOriginalLinkLabel(label)) return undefined;
  let url: URL;
  try { url = new URL(href); } catch { return undefined; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined;
  if (isQrLabel(label)) return { url: url.href, kind: "qr" };
  if (/\.(png|jpe?g|webp|gif)$/i.test(url.pathname)) return { url: url.href, kind: "image" };
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(url.pathname)) return { url: url.href, kind: "audio" };
  if (/\.(mp4|webm|mov|m4v)$/i.test(url.pathname)) return { url: url.href, kind: "video" };
  if (isMediaPreviewLabel(label)) {
    if (/音频|音頻|音声|오디오|\baudio\b/i.test(label)) return { url: url.href, kind: "audio" };
    if (/视频|視頻|動画|동영상|\bvideo\b/i.test(label)) return { url: url.href, kind: "video" };
    if (/图片|圖片|图像|圖像|画像|이미지|\bimage\b/i.test(label)) return { url: url.href, kind: "image" };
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
