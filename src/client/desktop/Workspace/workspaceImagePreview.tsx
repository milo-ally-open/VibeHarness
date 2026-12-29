import { useEffect, useRef, useState } from "react";
import { LuMaximize, LuZoomIn, LuZoomOut } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";

export function WorkspaceImagePreview({ url, path }: { readonly url: string; readonly path: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [fit, setFit] = useState(1);
  const [zoom, setZoom] = useState<number | null>(null);
  useEffect(() => {
    const element = viewport.current;
    if (!element || !size.width || !size.height) return;
    const measure = () => setFit(Math.min(1, Math.max(1, element.clientWidth - 40) / size.width,
      Math.max(1, element.clientHeight - 40) / size.height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [size]);
  const scale = zoom ?? fit;
  const changeZoom = (factor: number) => setZoom(Math.max(0.01, Math.min(8, scale * factor)));
  return <div className="workspace-image-preview">
    <div className="workspace-image-preview__toolbar">
      <button type="button" title={translate("browser.zoomOut")} aria-label={translate("browser.zoomOut")} onClick={() => changeZoom(0.8)} disabled={scale <= 0.01}><LuZoomOut size={16} /></button>
      <button type="button" title="100%" aria-label="100%" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
      <button type="button" title={translate("browser.zoomIn")} aria-label={translate("browser.zoomIn")} onClick={() => changeZoom(1.25)} disabled={scale >= 8}><LuZoomIn size={16} /></button>
      <button type="button" title={translate("workspace.fitImage")} aria-label={translate("workspace.fitImage")} onClick={() => setZoom(null)}><LuMaximize size={16} /></button>
    </div>
    <div className="workspace-image-preview__viewport" ref={viewport}>
      <img src={url} alt={path} draggable={false}
        style={size.width ? { width: size.width * scale, height: size.height * scale } : undefined}
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
    </div>
  </div>;
}
