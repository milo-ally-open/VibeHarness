import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { translate } from "../I18n/i18n.js";
import type { MediaLink } from "./mediaLinks.js";
import "./mediaPreview.css";

export function MediaPreview({ media, onClose }: {
  readonly media: MediaLink;
  readonly onClose: () => void;
}) {
  const [qrImage, setQrImage] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [qrFallback, setQrFallback] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", keydown);
    return () => { document.removeEventListener("keydown", keydown); previous?.focus(); };
  }, [onClose]);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setQrImage(undefined);
    if (media.kind === "qr" && qrFallback) {
      void QRCode.toDataURL(media.url, { margin: 3, width: 320, errorCorrectionLevel: "M" })
        .then((image) => { if (active) setQrImage(image); })
        .catch(() => { if (active) setFailed(true); });
    }
    return () => { active = false; };
  }, [media, qrFallback]);
  useEffect(() => {
    if (media.kind !== "qr" || qrFallback || imageLoaded) return;
    const timeout = window.setTimeout(() => setQrFallback(true), 5000);
    return () => window.clearTimeout(timeout);
  }, [media, qrFallback, imageLoaded]);
  return createPortal(
    <div className="mc-media-overlay" onClick={(event) => event.stopPropagation()} onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="mc-media-preview" role="dialog" aria-modal="true"
        aria-label={translate(media.kind === "qr" ? "media.linkQr" : "media.image")}>
        <header>
          <strong>{translate(media.kind === "qr" ? "media.linkQr" : "media.image")}</strong>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={translate("media.close")}>×</button>
        </header>
        <div className="mc-media-preview__body">
          {failed ? <p>{translate("media.failed")}</p>
            : media.kind === "qr" && qrFallback ? qrImage && <img src={qrImage} alt={translate("media.linkQr")} />
            : <img src={media.url} alt={translate("media.image")} referrerPolicy="no-referrer"
                onLoad={() => setImageLoaded(true)}
                onError={() => media.kind === "qr" ? setQrFallback(true) : setFailed(true)} />}
        </div>
        {media.kind === "qr" && qrFallback && <p>{translate("media.qrHint")}</p>}
        {/^https?:/i.test(media.url) && <a href={media.url} target="_blank" rel="noopener noreferrer"
          onClick={(event) => {
            event.stopPropagation();
            const browser = window.vibeHarness?.browser;
            if (!browser) return;
            event.preventDefault();
            void browser.openExternal(media.url).catch(() => {
              window.open(media.url, "_blank", "noopener,noreferrer");
            });
          }}>
          {translate("media.openOriginal")}
        </a>}
      </section>
    </div>, document.body,
  );
}

/** Render media in the conversation itself, with controls and no autoplay. */
export function InlineMediaPreview({ media, onEnlarge }: {
  readonly media: MediaLink;
  readonly onEnlarge: (media: MediaLink) => void;
}) {
  const [fallback, setFallback] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [qr, setQr] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (media.kind !== "qr" || fallback || loaded) return;
    const timeout = window.setTimeout(() => setFallback(true), 5000);
    return () => window.clearTimeout(timeout);
  }, [media.kind, fallback, loaded]);
  useEffect(() => {
    if (!fallback) return;
    let active = true;
    void QRCode.toDataURL(media.url, { margin: 3, width: 320, errorCorrectionLevel: "M" })
      .then((image) => { if (active) setQr(image); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [fallback, media.url]);
  if (failed) return <span className="mc-inline-media__error">{translate("media.failed")}</span>;
  if (media.kind === "audio") return <span className="mc-inline-media"><audio controls preload="none" src={media.url}
    onError={() => setFailed(true)} /></span>;
  if (media.kind === "video") return <span className="mc-inline-media"><video controls preload="metadata" src={media.url}
    onError={() => setFailed(true)} /></span>;
  const source = fallback ? qr : media.url;
  return <span className="mc-inline-media">
    {source && <button type="button" className="mc-inline-media__image"
      title={translate("toolCard.previewAlt")}
      onClick={() => onEnlarge({ kind: "image", url: source })}>
      <img src={source} alt={translate(media.kind === "qr" ? "media.linkQr" : "media.image")}
        referrerPolicy="no-referrer" onLoad={() => setLoaded(true)}
        onError={() => media.kind === "qr" && !fallback ? setFallback(true) : setFailed(true)} />
    </button>}
    {fallback && <small>{translate("media.qrHint")}</small>}
  </span>;
}
