import { useEffect, useRef, useState } from "react";
import type { TrendSeries } from "../lib/types";
import { formatDate } from "../lib/format";

/**
 * A lab test's values over time: a line with its reference band shaded and
 * out-of-range points marked. Plain SVG, no chart library.
 */
export function TrendChart({ series, height = 140 }: { series: TrendSeries; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(480);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(Math.round(e.contentRect.width), 200)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pts = series.points;
  const pad = { l: 36, r: 12, t: 10, b: 22 };
  const low = series.latest.refLow;
  const high = series.latest.refHigh;
  const values = pts.map((p) => p.value).concat([low, high].filter((v): v is number => v != null));
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  min -= span * 0.1;
  max += span * 0.1;
  const t0 = new Date(pts[0].date).getTime();
  const t1 = new Date(pts[pts.length - 1].date).getTime();
  const x = (d: string) =>
    pts.length === 1 ? (pad.l + width - pad.r) / 2 : pad.l + ((new Date(d).getTime() - t0) / (t1 - t0 || 1)) * (width - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min)) * (height - pad.t - pad.b);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));

  return (
    <div ref={box} className="w-full">
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${series.testName} trend`}>
      {(low != null || high != null) && (
        <rect
          x={pad.l}
          width={width - pad.l - pad.r}
          y={y(high ?? max)}
          height={Math.max(y(low ?? min) - y(high ?? max), 0)}
          className="fill-primary/10"
        />
      )}
      {[min, (min + max) / 2, max].map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} className="stroke-border" strokeDasharray="2 4" />
          <text x={pad.l - 6} y={y(v) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">
            {fmt(v)}
          </text>
        </g>
      ))}
      <path d={line} fill="none" className="stroke-primary" strokeWidth={2} />
      {pts.map((p) => (
        <circle
          key={p.labId}
          cx={x(p.date)}
          cy={y(p.value)}
          r={3.5}
          className={p.flag === "high" || p.flag === "low" ? "fill-destructive" : "fill-primary"}
        >
          <title>{`${formatDate(p.date)}: ${p.value}${series.units ? " " + series.units : ""}`}</title>
        </circle>
      ))}
      <text x={pad.l} y={height - 6} className="fill-muted-foreground text-[10px]">
        {formatDate(pts[0].date)}
      </text>
      {pts.length > 1 && (
        <text x={width - pad.r} y={height - 6} textAnchor="end" className="fill-muted-foreground text-[10px]">
          {formatDate(pts[pts.length - 1].date)}
        </text>
      )}
    </svg>
    </div>
  );
}
