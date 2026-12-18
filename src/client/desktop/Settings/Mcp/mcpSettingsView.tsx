import { useEffect, useState } from "react";
import { LuPlus, LuRefreshCw, LuTrash2 } from "react-icons/lu";

type McpConfigScope = "user" | "workspace";
type ConfiguredServer = {
  readonly name: string;
  readonly scope: McpConfigScope;
  readonly transport: "stdio" | "http";
  readonly enabled: boolean;
  readonly active: boolean;
  readonly command?: string;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly envNames: readonly string[];
  readonly envKeys: readonly string[];
  readonly headerKeys: readonly string[];
};
type McpSnapshot = {
  readonly servers: Record<string, {
    readonly transport: "stdio" | "http";
    readonly enabled: boolean;
    readonly status: string;
    readonly toolCount: number;
    readonly error?: string;
    readonly missingEnv?: readonly string[];
    readonly oauthAuthorized?: boolean;
  }>;
  readonly configuredServers: readonly ConfiguredServer[];
  readonly errors: readonly string[];
  readonly configFiles: readonly string[];
};
type Editor = {
  name: string;
  scope: McpConfigScope;
  transport: "stdio" | "http";
  command: string;
  args: string;
  endpoint: string;
  env: string;
  headers: string;
  timeoutMs: string;
  clearArgs: boolean;
};
type CredentialEditor = {
  readonly name: string;
  readonly scope: McpConfigScope;
  readonly envNames: readonly string[];
};

const blankEditor = (): Editor => ({
  name: "",
  scope: "workspace",
  transport: "stdio",
  command: "",
  args: "",
  endpoint: "",
  env: "",
  headers: "",
  timeoutMs: "",
  clearArgs: false,
});

export function McpSettingsView() {
  const [snapshot, setSnapshot] = useState<McpSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [credentialEditor, setCredentialEditor] = useState<CredentialEditor | null>(null);
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});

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

  async function mutate(url: string, init: RequestInit) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, init);
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `MCP 请求失败 (${response.status})`);
      setEditor(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function beginEdit(server: ConfiguredServer) {
    setEditor({
      ...blankEditor(),
      name: server.name,
      scope: server.scope,
      transport: server.transport,
      command: server.command ?? "",
      timeoutMs: server.timeoutMs?.toString() ?? "",
    });
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    try {
      const env = parseKeyValues(editor.env);
      const headers = parseKeyValues(editor.headers);
      const timeoutMs = editor.timeoutMs.trim() ? Number(editor.timeoutMs) : undefined;
      if (timeoutMs !== undefined && !Number.isInteger(timeoutMs)) {
        throw new Error("超时时间必须是毫秒整数。");
      }
      const server = editor.transport === "stdio"
        ? {
          transport: "stdio",
          ...(editor.command.trim() ? { command: editor.command.trim() } : {}),
          ...(editor.args.trim()
            ? { args: editor.args.split("\n").map((value) => value.trim()).filter(Boolean) }
            : {}),
          ...(editor.clearArgs ? { clearArgs: true } : {}),
          ...(env.values.size ? { env: Object.fromEntries(env.values) } : {}),
          ...(env.removals.length ? { removeEnv: env.removals } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        }
        : {
          transport: "http",
          ...(editor.endpoint.trim() ? { url: editor.endpoint.trim() } : {}),
          ...(headers.values.size ? { headers: Object.fromEntries(headers.values) } : {}),
          ...(headers.removals.length ? { removeHeaders: headers.removals } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        };
      await mutate("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: editor.scope, name: editor.name.trim(), server }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function saveCredential(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credentialEditor) return;
    const credentials = Object.fromEntries(credentialEditor.envNames.map((name) =>
      [name, credentialValues[name]?.trim() ?? ""],
    ));
    if (Object.values(credentials).some((value) => !value)) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.vibeHarness?.setMcpCredentials(credentials);
      if (!result?.ok) throw new Error("桌面凭据保存不可用，请重启 VibeHarness 后重试。");
      setCredentialEditor(null);
      setCredentialValues({});
      await load();
      if (result.warning) setError(result.warning);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  const editingExisting = Boolean(snapshot?.configuredServers.some((item) =>
    item.name === editor?.name && item.scope === editor.scope,
  ));

  return <section className="mc-settings__section">
    <header>
      <h2>MCP 工具服务器</h2>
      <p>通过 Model Context Protocol 接入外部工具。配置按用户和工作区分层加载。</p>
    </header>
    <div className="mc-settings__card">
      <div className="mc-settings__row">
        <div><strong>连接状态</strong><span>配置变更后重新连接 MCP 服务器。</span></div>
        <div className="mc-settings__actions">
          <button className="mc-settings__button" disabled={busy} onClick={() => void load(true)}>
            <LuRefreshCw size={14} />{busy ? "刷新中…" : "重新加载"}
          </button>
          <button className="mc-settings__button mc-settings__button--primary" disabled={busy}
            onClick={() => setEditor(blankEditor())}>
            <LuPlus size={14} />添加服务器
          </button>
        </div>
      </div>
      {error && <p className="git-error">{error}</p>}
      {snapshot?.errors.map((item) => <p className="git-error" key={item}>{item}</p>)}
      {!snapshot ? <p className="muted-note">正在读取 MCP 状态…</p>
        : snapshot.configuredServers.length === 0
          ? <p className="muted-note">尚未配置 MCP 服务器。</p>
          : snapshot.configuredServers.map((server) => {
            const status = snapshot.servers[server.name];
            return <div className="mc-settings__row" key={`${server.scope}:${server.name}`}>
              <div>
                <strong>{server.name} · {server.transport === "stdio" ? "本地进程" : "Streamable HTTP"}</strong>
                <span>{server.scope === "workspace" ? "工作区" : "用户"}{server.active ? " · 当前生效" : " · 被工作区配置覆盖"}
                  {server.command ? ` · ${server.command}` : ""}{server.endpoint ? ` · ${server.endpoint}` : ""}</span>
                <span>{status?.error ?? (status?.missingEnv?.length
                  ? `缺少环境变量：${status.missingEnv.join(", ")}`
                  : `${status?.toolCount ?? 0} 个工具 · ${statusLabel(status?.status ?? "not_loaded")}`)}</span>
                {status?.missingEnv?.length ? <span>
                  {window.vibeHarness
                    ? "可在此安全保存缺少的环境变量并即时重连；凭据会加密保存在本机。"
                    : "请设置缺少的系统环境变量并重启 VibeHarness，再重新加载；HTTP 认证也可以填写在请求头中。"}
                </span> : null}
                {server.enabled && status?.status !== "ready" && <span className="git-error">
                  Agent 尚未收到此服务器的工具。配置缺失、连接失败或等待授权时，不会向模型注册工具。
                </span>}
                {(server.envKeys.length > 0 || server.headerKeys.length > 0)
                  && <span>已配置字段：{[...server.envKeys, ...server.headerKeys].join(", ")}</span>}
              </div>
              <div className="mc-settings__actions">
                <span className="mc-settings__status">
                  {status?.status === "ready" ? `已连接 · ${status.toolCount} 个工具`
                    : !server.enabled ? "已停用"
                      : status?.status === "unconfigured" ? "待配置凭据"
                        : status?.status === "needs_auth" ? "需要授权"
                          : status?.status === "failed" ? "连接失败"
                            : statusLabel(status?.status ?? "not_loaded")}
                </span>
                <button className="mc-settings__button" disabled={busy}
                  onClick={() => void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}/enabled`, {
                    method: "PATCH",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ scope: server.scope, enabled: !server.enabled }),
                  })}>{server.enabled ? "停用" : "启用"}</button>
                <button className="mc-settings__button" disabled={busy} onClick={() => beginEdit(server)}>编辑</button>
                {server.envNames.length > 0 && window.vibeHarness &&
                  <button className="mc-settings__button" disabled={busy} onClick={() => {
                    setCredentialEditor({ name: server.name, scope: server.scope, envNames: server.envNames });
                    setCredentialValues(Object.fromEntries(server.envNames.map((name) => [name, ""])));
                    setError("");
                  }}>{status?.missingEnv?.length ? "配置凭据" : "更新凭据"}</button>}
                {server.transport === "http" && status?.status === "needs_auth" && <button
                  className="mc-settings__button" disabled={busy}
                  onClick={() => void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}/authorize`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ force: status.oauthAuthorized === true }),
                  })}>{status.oauthAuthorized ? "重新授权" : "授权"}</button>}
                {server.transport === "http" && status?.oauthAuthorized && <button
                  className="mc-settings__button" disabled={busy}
                  onClick={() => void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}/revoke`, {
                    method: "POST",
                  })}>解除授权</button>}
                <button className="mc-settings__button mc-settings__button--danger" disabled={busy}
                  onClick={() => {
                    if (window.confirm(`删除 MCP 服务器“${server.name}”？`)) {
                      void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}?scope=${server.scope}`, {
                        method: "DELETE",
                      });
                    }
                  }}><LuTrash2 size={13} />删除</button>
              </div>
              {credentialEditor?.name === server.name && credentialEditor.scope === server.scope && <form className="mc-mcp-editor mc-mcp-credential-editor"
                onSubmit={(event) => void saveCredential(event)}>
                <h3>配置 MCP 凭据</h3>
                <p className="muted-note">服务器：{credentialEditor.name} · 范围：{credentialEditor.scope === "user" ? "用户" : "工作区"}</p>
                {credentialEditor.envNames.map((name) => <label key={name}>环境变量 · {name}
                  <input type="password" value={credentialValues[name] ?? ""} autoComplete="off" spellCheck={false}
                    required onChange={(event) => setCredentialValues((current) => ({
                      ...current,
                      [name]: event.target.value,
                    }))} />
                </label>)}
                <p className="muted-note">变量名来自服务器配置中的占位符。凭据会加密保存在本机并触发服务器重新握手；只有连接成功并发现工具后，Agent 才会收到这些工具。</p>
                <div className="mc-settings__actions">
                  <button type="button" className="mc-settings__button" disabled={busy}
                    onClick={() => { setCredentialEditor(null); setCredentialValues({}); }}>取消</button>
                  <button type="submit" className="mc-settings__button mc-settings__button--primary"
                    disabled={busy || credentialEditor.envNames.some((name) => !credentialValues[name]?.trim())}>
                    {busy ? "保存并连接中…" : "加密保存并连接"}</button>
                </div>
              </form>}
            </div>;
          })}
      {editor && <form className="mc-mcp-editor" onSubmit={(event) => void save(event)}>
        <h3>{snapshot?.configuredServers.some((item) => item.name === editor.name && item.scope === editor.scope)
          ? "编辑 MCP 服务器" : "添加 MCP 服务器"}</h3>
        <label>名称<input required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}" value={editor.name}
          disabled={snapshot?.configuredServers.some((item) =>
            item.name === editor.name && item.scope === editor.scope)}
          onChange={(event) => setEditor({ ...editor, name: event.target.value })} /></label>
        <label>配置范围<select value={editor.scope} disabled={editingExisting} onChange={(event) => setEditor({
          ...editor, scope: event.target.value as McpConfigScope,
        })}><option value="workspace">当前工作区</option><option value="user">当前用户</option></select></label>
        <label>传输方式<select value={editor.transport} onChange={(event) => setEditor({
          ...editor, transport: event.target.value as Editor["transport"],
        })}><option value="stdio">本地进程（stdio）</option><option value="http">Streamable HTTP</option></select></label>
        {editor.transport === "stdio" ? <>
          <label>启动命令<input value={editor.command} placeholder="bunx" onChange={(event) => setEditor({
            ...editor, command: event.target.value,
          })} /></label>
          <label>参数（每行一个）<textarea value={editor.args} placeholder="留空保留已有参数" onChange={(event) => setEditor({
            ...editor, args: event.target.value,
          })} /></label>
          <label className="mc-mcp-checkbox"><input type="checkbox" checked={editor.clearArgs}
            onChange={(event) => setEditor({ ...editor, clearArgs: event.target.checked })} />清空已有参数</label>
          <KeyValueField title="环境变量" value={editor.env} onChange={(env) => setEditor({ ...editor, env })} />
        </> : <>
          <label>服务器 URL<input type="url" required={!editingExisting} value={editor.endpoint}
            placeholder={editingExisting ? "留空保留当前 URL" : "https://example.com/mcp"}
            onChange={(event) => setEditor({ ...editor, endpoint: event.target.value })} /></label>
          <KeyValueField title="HTTP 请求头" value={editor.headers}
            onChange={(headers) => setEditor({ ...editor, headers })} />
        </>}
        <label>超时（毫秒）<input type="number" min={1000} max={300000} step={1000}
          value={editor.timeoutMs}
          onChange={(event) => setEditor({ ...editor, timeoutMs: event.target.value })} /></label>
        <p className="muted-note">每行填写 KEY=VALUE；凭据不会显示在列表中。修改密钥用新值覆盖，删除密钥填写 -KEY。</p>
        <div className="mc-settings__actions">
          <button type="button" className="mc-settings__button" onClick={() => setEditor(null)}>取消</button>
          <button type="submit" className="mc-settings__button mc-settings__button--primary" disabled={busy}>
            {busy ? "保存中…" : "保存并连接"}
          </button>
        </div>
      </form>}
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
      <p className="muted-note">修改配置后服务器会重新连接。{"${VARIABLE}"} 只从桌面进程环境变量读取；缺少变量时服务器不会连接，Agent 也不会收到它的工具。每次调用 MCP 工具都会经过当前宿主的工具审批。</p>
    </div>
  </section>;
}

function KeyValueField(props: { title: string; value: string; onChange: (value: string) => void }) {
  return <label>{props.title}<textarea value={props.value} placeholder="TOKEN=${API_TOKEN}"
    onChange={(event) => props.onChange(event.target.value)} /></label>;
}

function parseKeyValues(value: string): { values: Map<string, string>; removals: string[] } {
  const values = new Map<string, string>();
  const removals: string[] = [];
  for (const line of value.split("\n").map((item) => item.trim()).filter(Boolean)) {
    if (line.startsWith("-") && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(line.slice(1))) {
      removals.push(line.slice(1));
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) throw new Error(`无效配置行“${line}”，请使用 KEY=VALUE 或 -KEY。`);
    values.set(line.slice(0, separator).trim(), line.slice(separator + 1));
  }
  return { values, removals };
}

function statusLabel(status: string): string {
  return ({
    ready: "已连接",
    connecting: "连接中",
    failed: "连接失败",
    needs_auth: "需要授权",
    unconfigured: "缺少配置",
    not_loaded: "未加载",
    disabled: "已停用",
  } as Record<string, string>)[status] ?? status;
}
