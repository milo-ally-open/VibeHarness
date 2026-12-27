import { InspectorSpeedCurve } from "./inspectorSpeedCurve.js";
import { InspectorTools } from "./inspectorTools.js";
import { InspectorUsage } from "./inspectorUsage.js";
import { formatNumber, translate } from "../I18n/i18n.js";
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
  readonly estimated: boolean;
  readonly speedSamples: readonly number[];
  readonly onOpenWorkspace: () => void;
  readonly onOpenQuickOpen: () => void;
  readonly onRevealWorkspace: () => void;
  readonly onOpenSearch: () => void;
  readonly onOpenReview: () => void;
  readonly onOpenSubagents: () => void;
  readonly onOpenGoal: () => void;
  readonly onOpenPlan: () => void;
  readonly onOpenSideChat: () => void;
  readonly onOpenTerminal: () => void;
  readonly onOpenBrowser: (url?: string) => void;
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
        onOpenGoal={props.onOpenGoal}
        onOpenPlan={props.onOpenPlan}
        onOpenSideChat={props.onOpenSideChat}
        onOpenTerminal={props.onOpenTerminal}
        onOpenBrowser={props.onOpenBrowser}
      />

      <section className="inspector-home__session" aria-label={translate("inspector.sessionInfo")}>
        <InspectorUsage
          hitRate={props.hitRate}
          inputTokens={props.inputTokens}
          outputTokens={props.outputTokens}
          cacheReadTokens={props.cacheReadTokens}
          cacheWriteTokens={props.cacheWriteTokens}
          estimated={props.estimated}
        />

        <article className="inspector-home__chart">
          <InspectorSpeedCurve samples={props.speedSamples} />
        </article>

        <article className="inspector-home__details">
          <div className="inspector-home__details-list">
            <DetailRow label={translate("inspector.workspace")} value={props.workspace || "—"} />
            <DetailRow label={translate("inspector.provider")} value={props.provider || "—"} />
            <DetailRow label={translate("inspector.model")} value={props.model || "—"} />
            <DetailRow label={translate("inspector.sessionId")} value={props.sessionId ?? "—"} mono />
            {props.contextWindow !== null && (
              <DetailRow
                label={translate("inspector.contextWindow")}
                value={formatNumber(props.contextWindow)}
              />
            )}
          </div>
          <div className="inspector-home__metrics">
            <MiniStat label={translate("inspector.toolCalls")} value={String(props.toolCalls)} />
            <MiniStat
              label={translate("inspector.speed")}
              value={props.speed === null ? "—" : `${props.speed.toFixed(1)} tok/s`}
            />
            <MiniStat label={translate("inspector.responseTime")} value={formatDuration(props.responseMs)} />
            <MiniStat label={translate("inspector.firstToken")} value={formatDuration(props.firstTokenMs)} />
          </div>
        </article>
      </section>
    </div>
  );
}
