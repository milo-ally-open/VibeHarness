import { useLayoutEffect, useId, useRef, useState } from "react";
import { translate } from "../I18n/i18n.js";
import "./inspectorSpeedCurve.css";

const HEIGHT = 96;
const PADDING = { top: 10, right: 8, bottom: 12, left: 30 };

function curvePath(points: Array<{ x: number; y: number }>) {
  const [first, ...rest] = points;
  if (!first) return "";

  let path = `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  let previous = first;
  for (const point of rest) {
    const midpoint = ((previous.x + point.x) / 2).toFixed(1);
    path += ` C${midpoint} ${previous.y.toFixed(1)} ${midpoint} ${point.y.toFixed(1)} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
    previous = point;
  }
  return path;
}

function niceMaximum(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

export function InspectorSpeedCurve({ samples }: { samples: readonly number[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const hasSamples = samples.length > 0;
  const gradientId = `inspector-speed-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const values = samples.map((value) => Math.max(0, value));
  const maximum = niceMaximum(Math.max(...values, 1));
  const plotWidth = Math.max(0, width - PADDING.left - PADDING.right);
  const plotHeight = HEIGHT - PADDING.top - PADDING.bottom;
  const points = values.map((value, index) => ({
    x: PADDING.left + (values.length > 1
      ? plotWidth * index / (values.length - 1)
      : plotWidth / 2),
    y: PADDING.top + (1 - value / maximum) * plotHeight,
    value,
  }));
  const line = curvePath(points);
  const baseline = HEIGHT - PADDING.bottom;
  const first = points[0];
  const last = points.at(-1);
  const area = first && last && points.length > 1
    ? `${line} L${last.x.toFixed(1)} ${baseline} L${first.x.toFixed(1)} ${baseline} Z`
    : "";

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateWidth = () => setWidth(container.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(container);
    return () => observer.disconnect();
  }, [hasSamples]);

  if (samples.length === 0) {
    return <p className="inspector-speed__empty">{translate("inspector.speedEmpty")}</p>;
  }

  return (
    <div className="inspector-speed" ref={containerRef}>
      <header className="inspector-speed__header">
        <span>{translate("inspector.speedLabel")}</span>
        <span className="inspector-speed__live">
          <i aria-hidden="true" />
          {translate("inspector.calls", { count: samples.length })}
        </span>
      </header>
      {width > 0 && (
        <svg
          className="inspector-speed__chart"
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={translate("inspector.speedAria")}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[1, 0.5, 0].map((ratio) => {
            const y = PADDING.top + (1 - ratio) * plotHeight;
            return (
              <g key={ratio}>
                <line
                  x1={PADDING.left}
                  x2={width - PADDING.right}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={ratio === 0 ? undefined : "2 4"}
                />
                <text x={0} y={y + 3}>{Math.round(maximum * ratio)}</text>
              </g>
            );
          })}
          {area && <path d={area} fill={`url(#${gradientId})`} />}
          {points.length > 1 && <path className="inspector-speed__line" d={line} />}
          {points.map((point, index) => (
            <circle
              key={index}
              cx={point.x}
              cy={point.y}
              r={index === points.length - 1 ? 2.8 : 1.8}
              fill="var(--accent)"
            >
              <title>{point.value.toFixed(1)} Token/s</title>
            </circle>
          ))}
        </svg>
      )}
    </div>
  );
}
