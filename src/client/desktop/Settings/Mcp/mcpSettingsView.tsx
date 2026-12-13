import { useEffect, useState } from "react";
import { LuRefreshCw } from "react-icons/lu";

type McpSnapshot = {
  readonly servers: Record<string, {
    readonly transport: "stdio" | "http";
    readonly enabled: boolean;
    readonly status: string;
    readonly toolCount: number;
    readonly error?: string;
    readonly missingEnv?: readonly string[];
  }>;
  readonly errors: readonly string[];
  readonly configFiles: readonly string[];
};

export function McpSettingsView() {
  const [snapshot, setSnapshot] = useState<McpSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load(reload = false) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(reload ? "/api/mcp/reload" : "/api/mcp", {
        ...(reload ? { method: "POST" } : {}),
      });
      const body = await response.json() as McpSnapshot & { error?: string };
      if (!response.ok) throw new Error(body.error ?? `MCP 请求失败 (${response.status})`);
      if (reload) {
        const latest = await fetch("/api/mcp");
        if (!latest.ok) throw new Error("读取 MCP 状态失败。");
        setSnapshot(await latest.json() as McpSnapshot);
      } else {
        setSnapshot(body);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return <section className="mc-settings__section">
    <header>
      <h2>MCP 工具服务器</h2>
      <p>通过 Model Context Protocol 接入外部工具。配置按用户和工作区分层加载。</p>
    </header>
    <div className="mc-settings__card">
      <div className="mc-settings__row">
        <div><strong>连接状态</strong><span>配置变更后重新连接 MCP 服务器。</span></div>
        <button className="mc-settings__button" disabled={busy} onClick={() => void load(true)}>
          <LuRefreshCw size={14} />{busy ? "刷新中…" : "重新加载"}
        </button>
      </div>
      {error && <p className="git-error">{error}</p>}
      {snapshot?.errors.map((item) => <p className="git-error" key={item}>{item}</p>)}
      {!snapshot ? <p className="muted-note">正在读取 MCP 状态…</p>
        : Object.keys(snapshot.servers).length === 0
          ? <p className="muted-note">尚未配置 MCP 服务器。</p>
          : Object.entries(snapshot.servers).map(([name, server]) => <div className="mc-settings__row" key={name}>
              <div>
                <strong>{name} · {server.transport === "stdio" ? "本地进程" : "Streamable HTTP"}</strong>
                <span>{server.error ?? (server.missingEnv?.length
                  ? `缺少环境变量：${server.missingEnv.join(", ")}`
                  : `${server.toolCount} 个工具`)}</span>
              </div>
              <span className="mc-settings__status">{server.enabled ? statusLabel(server.status) : "已停用"}</span>
            </div>)}
      {snapshot?.configFiles.map((path) => <div className="mc-settings__row" key={path}>
        <div><strong>配置文件</strong><code>{path}</code></div>
      </div>)}
      <pre className="mc-mcp-example">{`{
  "mcpServers": {
    "my-tools": {
      "command": "bunx",
      "args": ["my-mcp-server"],
      "env": { "API_KEY": "\${MY_API_KEY}" }
    }
  }
}`}</pre>
      <p className="muted-note">修改配置文件后选择“重新加载”。每次调用 MCP 工具都会经过当前宿主的工具审批。</p>
    </div>
  </section>;
}

function statusLabel(status: string): string {
  return ({
    ready: "已连接",
    connecting: "连接中",
    failed: "连接失败",
    unconfigured: "缺少配置",
    not_loaded: "未加载",
  } as Record<string, string>)[status] ?? status;
}
