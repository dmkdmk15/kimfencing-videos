import { useMemo, useState } from "react";
import { formatEnumLabel, type TouchRecord } from "../types";

interface ScoreProgressionChartProps {
  fencerName: string;
  opponentName: string;
  touches: TouchRecord[];
}

interface ScorePoint {
  index: number; // 1-based touch index
  forScore: number;
  againstScore: number;
  touch: TouchRecord;
  isPeriodStart: boolean;
}

export function ScoreProgressionChart({
  fencerName,
  opponentName,
  touches,
}: ScoreProgressionChartProps) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const { points, maxScore, bestForRun, bestAgainstRun } = useMemo(() => {
    let f = 0;
    let a = 0;
    let curForRun = 0;
    let curAgainstRun = 0;
    let maxForRun = 0;
    let maxAgainstRun = 0;
    let prevPeriod: number | null = null;

    const list: ScorePoint[] = touches.map((touch, i) => {
      const isFor = touch.result === "touch_for";
      if (isFor) {
        f += 1;
        curForRun += 1;
        curAgainstRun = 0;
        if (curForRun > maxForRun) maxForRun = curForRun;
      } else {
        a += 1;
        curAgainstRun += 1;
        curForRun = 0;
        if (curAgainstRun > maxAgainstRun) maxAgainstRun = curAgainstRun;
      }
      const isPeriodStart = prevPeriod !== null && touch.period !== prevPeriod;
      prevPeriod = touch.period;
      return {
        index: i + 1,
        forScore: f,
        againstScore: a,
        touch,
        isPeriodStart,
      };
    });

    const highest = Math.max(5, f, a);
    return {
      points: list,
      maxScore: highest,
      bestForRun: maxForRun,
      bestAgainstRun: maxAgainstRun,
    };
  }, [touches]);

  if (points.length === 0) {
    return null;
  }

  // SVG coordinate system
  const width = 640;
  const height = 210;
  const padLeft = 36;
  const padRight = 22;
  const padTop = 22;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const totalSteps = points.length;
  const xFor = (step: number) => padLeft + (step / totalSteps) * plotW;
  const yFor = (score: number) => padTop + plotH - (score / maxScore) * plotH;

  // Build stepped SVG path from (0, 0) through all touches
  const buildStepPath = (selector: (pt: ScorePoint) => number): string => {
    let d = `M ${xFor(0).toFixed(1)} ${yFor(0).toFixed(1)}`;
    let prevY = yFor(0);
    for (const pt of points) {
      const x = xFor(pt.index);
      const y = yFor(selector(pt));
      d += ` L ${x.toFixed(1)} ${prevY.toFixed(1)} L ${x.toFixed(1)} ${y.toFixed(1)}`;
      prevY = y;
    }
    return d;
  };

  const forPath = buildStepPath((pt) => pt.forScore);
  const againstPath = buildStepPath((pt) => pt.againstScore);

  // Clean horizontal Y-axis ticks
  const yTicks: number[] = [];
  if (maxScore <= 6) {
    for (let v = 0; v <= maxScore; v += 1) yTicks.push(v);
  } else {
    const step = maxScore <= 10 ? 2 : 5;
    for (let v = 0; v <= maxScore; v += step) yTicks.push(v);
    if (yTicks[yTicks.length - 1] !== maxScore) yTicks.push(maxScore);
  }

  const activePoint =
    selectedIdx !== null && selectedIdx >= 0 && selectedIdx < points.length
      ? points[selectedIdx]
      : null;

  const colWidth = plotW / totalSteps;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Score Progression
          </h3>
          <span className="font-mono text-[11px] text-slate-400">
            0-0 → {points[points.length - 1].forScore}-{points[points.length - 1].againstScore}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
          <span className="inline-flex items-center gap-1.5 text-emerald-700">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
            {fencerName}
          </span>
          <span className="inline-flex items-center gap-1.5 text-rose-700">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-600" />
            {opponentName}
          </span>
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto select-none"
          role="img"
          aria-label={`Score progression from 0-0 to ${points[points.length - 1].forScore}-${points[points.length - 1].againstScore}`}
          onMouseLeave={() => setSelectedIdx(null)}
        >
          {/* Horizontal gridlines + Y labels */}
          {yTicks.map((tick) => {
            const y = yFor(tick);
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke={tick === 0 ? "#cbd5e1" : "#f1f5f9"}
                  strokeWidth={tick === 0 ? 1.2 : 1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 font-mono"
                  fontSize="10"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Period dividers */}
          {points.map((pt) => {
            if (!pt.isPeriodStart) return null;
            const x = xFor(pt.index - 0.5);
            return (
              <g key={`p-${pt.index}`}>
                <line
                  x1={x}
                  y1={padTop}
                  x2={x}
                  y2={padTop + plotH}
                  stroke="#94a3b8"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <text
                  x={x + 4}
                  y={padTop + 10}
                  className={`font-mono font-semibold ${
                    pt.touch.period >= 4 ? "fill-amber-600" : "fill-slate-500"
                  }`}
                  fontSize="10"
                >
                  {pt.touch.period >= 4 ? "PRIO" : `P${pt.touch.period}`}
                </text>
              </g>
            );
          })}

          {/* Start label + X-axis end label */}
          <text
            x={xFor(0)}
            y={height - 8}
            textAnchor="middle"
            className="fill-slate-400 font-mono"
            fontSize="10"
          >
            Start
          </text>
          <text
            x={xFor(totalSteps)}
            y={height - 8}
            textAnchor="end"
            className="fill-slate-400 font-mono"
            fontSize="10"
          >
            Touch {totalSteps}
          </text>

          {/* Active vertical hover/tap guide */}
          {activePoint ? (
            <line
              x1={xFor(activePoint.index)}
              y1={padTop}
              x2={xFor(activePoint.index)}
              y2={padTop + plotH}
              stroke="#cbd5e1"
              strokeWidth="1.5"
              strokeDasharray="2 2"
            />
          ) : null}

          {/* Opponent stepped line (rose) */}
          <path
            d={againstPath}
            fill="none"
            stroke="#e11d48"
            strokeWidth="2.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Our fencer stepped line (emerald) */}
          <path
            d={forPath}
            fill="none"
            stroke="#059669"
            strokeWidth="2.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Interactive touch dots + generous hit zones */}
          {points.map((pt, idx) => {
            const isFor = pt.touch.result === "touch_for";
            const cx = xFor(pt.index);
            const cy = yFor(isFor ? pt.forScore : pt.againstScore);
            const isActive = selectedIdx === idx;
            const fill = isFor ? "#059669" : "#e11d48";

            return (
              <g
                key={pt.touch.id ?? idx}
                className="cursor-pointer"
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => setSelectedIdx((cur) => (cur === idx ? null : idx))}
              >
                {/* Invisible full-height hit strip for easy mobile tapping */}
                <rect
                  x={cx - colWidth / 2}
                  y={padTop}
                  width={Math.max(colWidth, 14)}
                  height={plotH}
                  fill="transparent"
                />
                {isActive ? (
                  <circle cx={cx} cy={cy} r={8.5} fill={fill} opacity={0.18} />
                ) : null}
                <circle
                  cx={cx}
                  cy={cy}
                  r={isActive ? 4.8 : 3.4}
                  fill={fill}
                  stroke={pt.touch.needs_verification ? "#f59e0b" : "#ffffff"}
                  strokeWidth={pt.touch.needs_verification ? 2 : 1.5}
                />
              </g>
            );
          })}
        </svg>
      </div>

      {/* Interactive touch callout or summary footer */}
      {activePoint ? (
        <div
          className={`rounded-lg border px-3 py-2.5 text-xs space-y-1 transition ${
            activePoint.touch.result === "touch_for"
              ? "border-emerald-200 bg-emerald-50/70"
              : "border-rose-200 bg-rose-50/70"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-bold text-slate-900">
              #{activePoint.index} ·{" "}
              {activePoint.touch.period >= 4 ? "PRIO" : `P${activePoint.touch.period}`}{" "}
              {activePoint.touch.timestamp}
            </span>
            <span
              className={`font-mono font-bold px-1.5 py-0.5 rounded ${
                activePoint.touch.result === "touch_for"
                  ? "bg-emerald-600 text-white"
                  : "bg-rose-600 text-white"
              }`}
            >
              {activePoint.forScore}-{activePoint.againstScore} ·{" "}
              {activePoint.touch.result === "touch_for" ? "Touch Scored" : "Touch Received"}
            </span>
            <span className="text-slate-600">
              {formatEnumLabel(activePoint.touch.strip_zone)}
              {activePoint.touch.habit_tag && activePoint.touch.habit_tag !== "none"
                ? ` · ${formatEnumLabel(activePoint.touch.habit_tag)}`
                : ""}
            </span>
          </div>
          <p className="text-slate-800 leading-snug">{activePoint.touch.action_summary}</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-0.5 border-t border-slate-100">
          <span>Hover or tap any dot on the chart to inspect that touch.</span>
          <div className="flex items-center gap-3 font-mono text-[11px]">
            <span className="text-emerald-700 font-semibold">
              Best run: {bestForRun} straight
            </span>
            <span className="text-rose-700 font-semibold">
              Opp best run: {bestAgainstRun} straight
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
