import { useEffect, useState } from "react";

type FallbackSetting = { enabled: boolean };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body
      ? String(body.error)
      : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

export function ProviderFallbackView() {
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void request<FallbackSetting>("/api/provider-fallback")
      .then((setting) => {
        if (active) setEnabled(setting.enabled);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function toggle(nextEnabled: boolean) {
    setBusy(true);
    setError("");
    try {
      const setting = await request<FallbackSetting>("/api/provider-fallback", {
        method: "PUT",
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      setEnabled(setting.enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="mc-settings__row">
      <div>
        <strong>故障时切换模型</strong>
        <span>超时、限流或网络故障时尝试兼容的备用模型；认证错误、请求错误和上下文溢出不会切换。</span>
      </div>
      <label className="mc-learning__toggle">
        <input
          aria-label="故障时切换模型"
          type="checkbox"
          checked={enabled}
          disabled={loading || busy}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span>{loading ? "读取中…" : enabled ? "已开启" : "已关闭"}</span>
      </label>
    </div>
    {error && <p className="git-error" role="alert">{error}</p>}
  </>;
}
