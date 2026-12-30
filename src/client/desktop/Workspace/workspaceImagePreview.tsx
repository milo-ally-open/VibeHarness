import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LuMaximize, LuZoomIn, LuZoomOut } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import {
  clampWorkspaceImageScale,
  workspaceImageAnchorScrollDelta,
  WORKSPACE_IMAGE_MAX_SCALE,
  WORKSPACE_IMAGE_MIN_SCALE,
  workspaceImageWheelFactor,
  type WorkspaceImageZoomAnchor,
} from "./workspaceImageZoom.js";

export function WorkspaceImagePreview({ url, path }: { readonly url: string; readonly path: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const anchor = useRef<WorkspaceImageZoomAnchor | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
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
  function setScale(next: number | null, x?: number, y?: number) {
    const view = viewport.current;
    const rect = image.current?.getBoundingClientRect();
    const bounds = view?.getBoundingClientRect();
    if (view && rect?.width && rect.height && bounds && next !== null) {
      const clientX = x ?? bounds.left + view.clientWidth / 2;
      const clientY = y ?? bounds.top + view.clientHeight / 2;
      anchor.current = {
        x: clientX, y: clientY,
        u: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
        v: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
      };
    } else anchor.current = null;
    setZoom(next === null ? null : clampWorkspaceImageScale(next));
  }
  const changeZoom = (factor: number, x?: number, y?: number) => setScale(scale * factor, x, y);
  useLayoutEffect(() => {
    const point = anchor.current;
    const view = viewport.current;
    const rect = image.current?.getBoundingClientRect();
    if (!point || !view || !rect) return;
    anchor.current = null;
    const delta = workspaceImageAnchorScrollDelta(point, rect);
    view.scrollLeft += delta.left;
    view.scrollTop += delta.top;
  }, [scale]);
  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      changeZoom(workspaceImageWheelFactor(event.deltaY, event.deltaMode, view.clientHeight), event.clientX, event.clientY);
    };
    view.addEventListener("wheel", wheel, { passive: false });
    return () => view.removeEventListener("wheel", wheel);
  }, [scale]);
  return <div className="workspace-image-preview">
    <div className="workspace-image-preview__toolbar">
      <button type="button" title={translate("browser.zoomOut")} aria-label={translate("browser.zoomOut")} onClick={() => changeZoom(0.8)} disabled={scale <= WORKSPACE_IMAGE_MIN_SCALE}><LuZoomOut size={16} /></button>
      <button type="button" title="100%" aria-label="100%" onClick={() => setScale(1)}>{Math.round(scale * 100)}%</button>
      <button type="button" title={translate("browser.zoomIn")} aria-label={translate("browser.zoomIn")} onClick={() => changeZoom(1.25)} disabled={scale >= WORKSPACE_IMAGE_MAX_SCALE}><LuZoomIn size={16} /></button>
      <button type="button" title={translate("workspace.fitImage")} aria-label={translate("workspace.fitImage")} onClick={() => setScale(null)}><LuMaximize size={16} /></button>
    </div>
    <div className="workspace-image-preview__viewport" ref={viewport}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          changeZoom(1.25);
        } else if (event.key === "-") {
          event.preventDefault();
          changeZoom(0.8);
        } else if (event.key === "0") {
          event.preventDefault();
          setScale(null);
        } else if (event.key === "1") {
          event.preventDefault();
          setScale(1);
        }
      }}
      onDoubleClick={(event) => setScale(scale < 1 ? 1 : null, event.clientX, event.clientY)}
      onPointerDown={(event) => {
        const view = event.currentTarget;
        if (event.button !== 0 || (view.scrollWidth <= view.clientWidth && view.scrollHeight <= view.clientHeight)) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: view.scrollLeft, top: view.scrollTop };
        view.dataset.dragging = "true";
        view.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state || state.id !== event.pointerId) return;
        event.currentTarget.scrollLeft = state.left + state.x - event.clientX;
        event.currentTarget.scrollTop = state.top + state.y - event.clientY;
      }}
      onLostPointerCapture={(event) => { drag.current = null; delete event.currentTarget.dataset.dragging; }}
      onPointerUp={(event) => {
        if (drag.current?.id === event.pointerId) {
          drag.current = null;
          delete event.currentTarget.dataset.dragging;
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}>
      <div className="workspace-image-preview__stage">
      <img ref={image} src={url} alt={path} draggable={false}
        style={size.width ? { width: size.width * scale, height: size.height * scale } : undefined}
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      </div>
    </div>
  </div>;
}
