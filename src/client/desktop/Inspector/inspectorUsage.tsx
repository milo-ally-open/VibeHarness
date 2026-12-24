import "./inspectorUsage.css";
import { formatNumber, translate } from "../I18n/i18n.js";

type InspectorUsageProps = {
  hitRate: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  estimated: boolean;
};

function formatTokens(value: number | null) {
  return value === null ? translate("usage.unreported") : formatNumber(value);
}

function HitRate({ value }: { value: number | null }) {
  const size = 62;
  const stroke = 5.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const ratio = value === null ? 0 : Math.min(1, Math.max(0, value));
  const label = value === null
    ? translate("usage.notReported")
    : `${Math.min(value * 100, 100).toFixed(1)}%`;

  return (
    <svg
      className="inspector-usage__ring"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`${translate("usage.cacheRate")} ${label}`}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="var(--surface)"
        strokeWidth={stroke}
      />
      {ratio > 0 && (
        <circle
          className="inspector-usage__ring-value"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${ratio * circumference} ${circumference}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
      <text
        x="50%"
        y="50%"
        textAnchor="middle"
        dominantBaseline="central"
      >
        {label}
      </text>
    </svg>
  );
}

export function InspectorUsage(props: InspectorUsageProps) {
  const segments = [
    { id: "read", label: translate("usage.cacheHit"), value: props.cacheReadTokens },
    { id: "write", label: translate("usage.cacheWrite"), value: props.cacheWriteTokens },
    { id: "input", label: translate("usage.input"), value: props.inputTokens },
    { id: "output", label: translate("usage.output"), value: props.outputTokens },
  ];

  return (
    <section className="inspector-usage" aria-label={translate("usage.visualization")}>
      <article className="inspector-usage__card inspector-usage__hit">
        <span className="inspector-usage__label">{translate("usage.cacheRate")}</span>
        <HitRate value={props.hitRate} />
        <span className="inspector-usage__hint">{translate("usage.latest")}</span>
      </article>
      <article className="inspector-usage__card inspector-usage__tokens">
        <span className="inspector-usage__label">
          {translate("usage.tokenBreakdown")}{props.estimated ? ` · ${translate("usage.liveEstimate")}` : ""}
        </span>
        <div className="inspector-usage__bar" aria-hidden="true">
          {segments.map(({ id, value }) => value !== null && value > 0 && (
            <span
              className={`inspector-usage__segment inspector-usage__segment--${id}`}
              key={id}
              style={{ flexGrow: value }}
            />
          ))}
        </div>
        <ul className="inspector-usage__legend">
          {segments.map(({ id, label, value }) => (
            <li key={id}>
              <span className={`inspector-usage__dot inspector-usage__dot--${id}`} />
              <span className="inspector-usage__name">{label}</span>
              <span className="inspector-usage__value">{formatTokens(value)}</span>
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
}
