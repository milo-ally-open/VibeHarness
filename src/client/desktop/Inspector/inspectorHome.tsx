import { InspectorSpeedCurve } from "./inspectorSpeedCurve.js";
import { InspectorTools } from "./inspectorTools.js";
import { InspectorUsage } from "./inspectorUsage.js";
import "./inspectorHome.css";

type InspectorHomeProps = {
  readonly workspace: string;
  readonly sessionId: string | null;
  readonly provider: string;
  readonly model: string;
  readonly contextWindow: number | null;
  readonly toolCalls: number;
  readonly speed: number | null;
  readonly responseMs: number | null;
  readonly firstTokenMs: number | null;
  readonly hitRate: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly speedSamples: readonly number[];
  readonly onOpenWorkspace: () => void;
  readonly onOpenQuickOpen: () => void;
  readonly onRevealWorkspace: () => void;
  readonly onOpenSearch: () => void;
  readonly onOpenReview: () => void;
  readonly onOpenSubagents: () => void;
  readonly onOpenSideChat: () => void;
  readonly onOpenTerminal: () => void;
};

function formatDuration(value: number | null): string {
  if (value === null) return "—";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

function DetailRow({ label, value, mono = false }: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}) {
  return (
    <div className="inspector-home__detail">
      <span>{label}</span>
      <strong className={mono ? "is-mono" : undefined} title={value}>{value}</strong>
    </div>
  );
}

function MiniStat({ label, value }: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="inspector-home__mini">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function InspectorHome(props: InspectorHomeProps) {
  return (
    <div className="inspector-home">
      <InspectorTools
        onOpenWorkspace={props.onOpenWorkspace}
        onOpenQuickOpen={props.onOpenQuickOpen}
        onRevealWorkspace={props.onRevealWorkspace}
        onOpenSearch={props.onOpenSearch}
        onOpenReview={props.onOpenReview}
        onOpenSubagents={props.onOpenSubagents}
        onOpenSideChat={props.onOpenSideChat}
        onOpenTerminal={props.onOpenTerminal}
      />

      <section className="inspector-home__session" aria-label="会话信息">
        <InspectorUsage
          hitRate={props.hitRate}
          inputTokens={props.inputTokens}
          outputTokens={props.outputTokens}
          cacheReadTokens={props.cacheReadTokens}
          cacheWriteTokens={props.cacheWriteTokens}
        />

        <article className="inspector-home__chart">
          <InspectorSpeedCurve samples={props.speedSamples} />
        </article>

        <article className="inspector-home__details">
          <div className="inspector-home__details-list">
            <DetailRow label="工作区" value={props.workspace || "—"} />
            <DetailRow label="服务商" value={props.provider || "—"} />
            <DetailRow label="模型" value={props.model || "—"} />
            <DetailRow label="会话 ID" value={props.sessionId ?? "—"} mono />
            {props.contextWindow !== null && (
              <DetailRow
                label="上下文窗口"
                value={props.contextWindow.toLocaleString()}
              />
            )}
          </div>
          <div className="inspector-home__metrics">
            <MiniStat label="工具调用" value={String(props.toolCalls)} />
            <MiniStat
              label="生成速度"
              value={props.speed === null ? "—" : `${props.speed.toFixed(1)} tok/s`}
            />
            <MiniStat label="响应时间" value={formatDuration(props.responseMs)} />
            <MiniStat label="首字延迟" value={formatDuration(props.firstTokenMs)} />
          </div>
        </article>
      </section>
    </div>
  );
}
