import "./inspectorUsage.css";

type InspectorUsageProps = {
  hitRate: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
};

function formatTokens(value: number | null) {
  return value === null ? "未报告" : value.toLocaleString();
}

function HitRate({ value }: { value: number | null }) {
  const size = 62;
  const stroke = 5.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const ratio = value === null ? 0 : Math.min(1, Math.max(0, value));
  const label = value === null
    ? "未报告"
    : `${Math.min(value * 100, 100).toFixed(1)}%`;

  return (
    <svg
      className="inspector-usage__ring"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`缓存命中率 ${label}`}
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
    { id: "read", label: "缓存命中", value: props.cacheReadTokens },
    { id: "write", label: "缓存写入", value: props.cacheWriteTokens },
    { id: "input", label: "未缓存输入", value: props.inputTokens },
    { id: "output", label: "输出", value: props.outputTokens },
  ];

  return (
    <section className="inspector-usage" aria-label="本轮用量可视化">
      <article className="inspector-usage__card inspector-usage__hit">
        <span className="inspector-usage__label">缓存命中率</span>
        <HitRate value={props.hitRate} />
        <span className="inspector-usage__hint">最近一次模型请求</span>
      </article>
      <article className="inspector-usage__card inspector-usage__tokens">
        <span className="inspector-usage__label">Token 构成</span>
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
