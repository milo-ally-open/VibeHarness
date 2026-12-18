import { useEffect, useState } from "react";
import { LuFileText, LuLoaderCircle, LuRefreshCw } from "react-icons/lu";
import { Markdown } from "../Chat/markdown.js";
import "./planDocumentPanel.css";

type PlanFile = {
  readonly path: string;
  readonly content: string;
  readonly size: number;
};

export function PlanDocumentPanel({
  workspace,
  path,
  version,
}: {
  readonly workspace: string;
  readonly path: string;
  readonly version: number;
}) {
  const [file, setFile] = useState<PlanFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void fetch(`/api/workspace/file?path=${encodeURIComponent(path)}`, {
      headers: { "x-vibeharness-workspace": workspace },
      signal: controller.signal,
    }).then(async (response) => {
      const value = await response.json() as PlanFile & { readonly error?: string };
      if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
      setFile(value);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setFile(null);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [path, version, workspace]);

  const refresh = () => {
    setLoading(true);
    setError("");
    void fetch(`/api/workspace/file?path=${encodeURIComponent(path)}`, {
      headers: { "x-vibeharness-workspace": workspace },
    }).then(async (response) => {
      const value = await response.json() as PlanFile & { readonly error?: string };
      if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
      setFile(value);
    }).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => setLoading(false));
  };

  return <section className="plan-document-panel" aria-label="计划文档">
    <header className="plan-document-panel__head">
      <span><LuFileText size={15} />{path}</span>
      <button type="button" title="刷新计划" aria-label="刷新计划" disabled={loading} onClick={refresh}>
        {loading ? <LuLoaderCircle className="plan-document-panel__spin" size={14} /> : <LuRefreshCw size={14} />}
      </button>
    </header>
    {error && <p className="plan-document-panel__error" role="alert">无法读取计划：{error}</p>}
    {loading && !file ? <p className="plan-document-panel__loading">正在读取计划文档…</p>
      : file ? <div className="plan-document-panel__body"><Markdown content={file.content} /></div>
        : !error ? <p className="plan-document-panel__empty">计划文档尚不可用。</p> : null}
  </section>;
}
