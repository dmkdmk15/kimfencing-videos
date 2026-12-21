import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getDashboardMetrics } from "../api";
import {
  formatEnumLabel,
  getHabitDescription,
  type DashboardMetrics,
  type Fencer,
} from "../types";
import { MomentumClutchStats } from "./MomentumClutchStats";
import { PhasePerformance } from "./PhasePerformance";
import { StripZonePerformance } from "./StripZonePerformance";

interface HabitDashboardTabProps {
  fencers: Fencer[];
}

const TIMEFRAMES: { value: "7d" | "30d" | "90d" | "season" | "all"; label: string }[] = [
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "season", label: "Season" },
  { value: "all", label: "All Time" },
];

const FENCER_TOGGLE_OPTIONS = [
  { value: "Natalie Kim", label: "Natalie" },
  { value: "Rylie Kim", label: "Rylie" },
] as const;

export function HabitDashboardTab(_props: HabitDashboardTabProps) {
  const [selectedFencer, setSelectedFencer] = useState<string>(() => {
    try {
      const saved = window.sessionStorage.getItem("kf_fencer_dashboard");
      if (FENCER_TOGGLE_OPTIONS.some((opt) => opt.value === saved) && saved) return saved;
    } catch {
      // ignore storage errors
    }
    return FENCER_TOGGLE_OPTIONS[0].value;
  });

  useEffect(() => {
    try {
      window.sessionStorage.setItem("kf_fencer_dashboard", selectedFencer);
    } catch {
      // ignore storage errors
    }
  }, [selectedFencer]);
  const [timeframe, setTimeframe] = useState<"7d" | "30d" | "90d" | "season" | "all">("7d");
  const [opponentHandedness, setOpponentHandedness] = useState<"all" | "Right" | "Left">("all");
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getDashboardMetrics(selectedFencer, timeframe, opponentHandedness)
      .then((data) => {
        if (active) setMetrics(data);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedFencer, timeframe, opponentHandedness]);

  const maxHabitError = Math.max(1, ...(metrics?.habit_errors.map((h) => h.count) ?? [1]));
  const maxPositive = Math.max(1, ...(metrics?.positive_habits.map((h) => h.count) ?? [1]));

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <section className="bg-white border border-strip-hairline rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="radiogroup"
            aria-label="Filter by fencer"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl"
          >
            {FENCER_TOGGLE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selectedFencer === opt.value}
                onClick={() => setSelectedFencer(opt.value)}
                className={`min-h-[34px] px-3.5 rounded-lg text-xs font-semibold transition ${
                  selectedFencer === opt.value
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl">
            {(
              [
                { value: "all", label: "All Opp." },
                { value: "Right", label: "vs. RH" },
                { value: "Left", label: "vs. LH" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setOpponentHandedness(opt.value)}
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold transition ${
                  opponentHandedness === opt.value
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-5 gap-1 p-1 bg-slate-100 rounded-xl">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.value}
              type="button"
              onClick={() => setTimeframe(tf.value)}
              className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold transition ${
                timeframe === tf.value
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
      </section>

      {loading || !metrics ? (
        <div className="bg-white border border-strip-hairline rounded-2xl p-12 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading fencing insights...
        </div>
      ) : metrics.summary.bouts_count === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-sm text-slate-500">
          No bouts found for <span className="font-semibold text-slate-800">{metrics.fencer_name}</span> in this timeframe.
        </div>
      ) : (
        <>
          {/* Summary Strip Metrics */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-strip-hairline rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Bouts Logged</p>
              <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                {metrics.summary.bouts_count}
              </p>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                {metrics.summary.total_touches} verified touches
              </p>
            </div>

            <div className="bg-white border border-strip-hairline rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Touch Efficiency</p>
              <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
                {metrics.summary.touch_win_pct}%
              </p>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                {metrics.summary.touches_for} scored · {metrics.summary.touches_against} received
              </p>
            </div>

            <div className="bg-white border border-strip-hairline rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Top Costly Leak</p>
              <p className="text-sm font-bold text-rose-700 mt-1.5">
                {metrics.summary.top_error_habit
                  ? formatEnumLabel(metrics.summary.top_error_habit)
                  : "None logged"}
              </p>
              {metrics.summary.top_error_habit ? (
                <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                  {getHabitDescription(metrics.summary.top_error_habit)}
                </p>
              ) : null}
              <p className="text-xs text-slate-500 mt-1">
                {metrics.habit_errors[0]
                  ? `${metrics.habit_errors[0].count} touches received`
                  : "0 touches received"}
              </p>
            </div>

            <div className="bg-white border border-strip-hairline rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Top Scoring Engine</p>
              <p className="text-sm font-bold text-emerald-700 mt-1.5">
                {metrics.summary.top_positive_habit
                  ? formatEnumLabel(metrics.summary.top_positive_habit)
                  : "None logged"}
              </p>
              {metrics.summary.top_positive_habit ? (
                <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                  {getHabitDescription(metrics.summary.top_positive_habit)}
                </p>
              ) : null}
              <p className="text-xs text-slate-500 mt-1">
                {metrics.positive_habits[0]
                  ? `${metrics.positive_habits[0].count} touches scored`
                  : "0 touches scored"}
              </p>
            </div>
          </section>

          {/* 1. Top Scoring Engines (left) & Top Leaks (right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section className="lg:col-span-6 bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Top Scoring Engines</h3>
                <p className="text-xs text-slate-500">
                  Most reliable actions leading to touches scored
                </p>
              </div>

              {metrics.positive_habits.length === 0 ? (
                <p className="text-sm text-slate-500 py-6 text-center">No scoring engines recorded yet.</p>
              ) : (
                <div className="space-y-3.5">
                  {metrics.positive_habits.map((item) => {
                    const desc = getHabitDescription(item.habit_tag);
                    return (
                      <div key={item.habit_tag} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-800">
                            {formatEnumLabel(item.habit_tag)}
                          </span>
                          <span className="font-mono text-slate-600 tabular-nums shrink-0">
                            {item.count} ({item.pct_of_touches_for}%)
                          </span>
                        </div>
                        {desc ? (
                          <p className="text-[11px] text-slate-400 leading-snug">{desc}</p>
                        ) : null}
                        <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-emerald-600"
                            style={{ width: `${Math.max(6, (item.count / maxPositive) * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="lg:col-span-6 bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Top Leaks</h3>
                <p className="text-xs text-slate-500">
                  Most frequent habits leading to touches received
                </p>
              </div>

              {metrics.habit_errors.length === 0 ? (
                <p className="text-sm text-slate-500 py-6 text-center">No recurring leaks recorded.</p>
              ) : (
                <div className="space-y-3.5">
                  {metrics.habit_errors.map((item) => {
                    const desc = getHabitDescription(item.habit_tag);
                    return (
                      <div key={item.habit_tag} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-800">
                            {formatEnumLabel(item.habit_tag)}
                          </span>
                          <span className="font-mono text-slate-600 tabular-nums shrink-0">
                            {item.count} ({item.pct_of_touches_against}%)
                          </span>
                        </div>
                        {desc ? (
                          <p className="text-[11px] text-slate-400 leading-snug">{desc}</p>
                        ) : null}
                        <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-rose-600"
                            style={{ width: `${Math.max(6, (item.count / maxHabitError) * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* 2. Compact Horizontal Visual Strip Diagram */}
          <StripZonePerformance zones={metrics.strip_zones} />

          {/* 2b. Performance by Bout Phase */}
          {metrics.phase_stats && metrics.phase_stats.length > 0 ? (
            <PhasePerformance phases={metrics.phase_stats} />
          ) : null}

          {/* 2c. Momentum & Clutch Splits */}
          {metrics.momentum_stats ? (
            <MomentumClutchStats stats={metrics.momentum_stats} />
          ) : null}

          {/* 3. Tactical vs Execution Error % Over Time (Aggregated by Date) */}
          <section className="bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Tactical vs. Execution Errors Over Time
                </h3>
                <p className="text-xs text-slate-500">
                  Percentage of wrong plan or timing (Tactical) vs. right read with a missed finish or parry (Execution), aggregated by date
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                <span className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-800 font-semibold">
                  Tactical {metrics.error_type_totals.tactical_pct}% ({metrics.error_type_totals.tactical})
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 font-semibold">
                  Execution {metrics.error_type_totals.execution_pct}% ({metrics.error_type_totals.execution})
                </span>
              </div>
            </div>

            <ErrorRatioTrendSvgChart series={metrics.error_ratio_series} />
          </section>
        </>
      )}
    </div>
  );
}

interface ErrorRatioTrendSvgChartProps {
  series: DashboardMetrics["error_ratio_series"];
}

function ErrorRatioTrendSvgChart({ series }: ErrorRatioTrendSvgChartProps) {
  const validSeries = series.filter((pt) => pt.tactical + pt.execution > 0);
  if (validSeries.length === 0) {
    return (
      <div className="h-48 rounded-xl border border-dashed border-slate-200 flex items-center justify-center text-xs text-slate-500">
        No tactical or execution error trend points recorded yet.
      </div>
    );
  }

  const width = 640;
  const height = 200;
  const padL = 38;
  const padR = 18;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xForIdx = (idx: number) =>
    validSeries.length === 1
      ? padL + plotW / 2
      : padL + (idx / (validSeries.length - 1)) * plotW;

  const yForPct = (pct: number) => padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const tacticalPoints = validSeries
    .map((pt, idx) => `${xForIdx(idx)},${yForPct(pt.tactical_pct)}`)
    .join(" ");
  const executionPoints = validSeries
    .map((pt, idx) => `${xForIdx(idx)},${yForPct(pt.execution_pct)}`)
    .join(" ");

  return (
    <div className="space-y-3">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-48 overflow-visible"
        role="img"
        aria-label="Tactical vs Execution error percentage over time by date"
      >
        {[0, 25, 50, 75, 100].map((tick) => {
          const y = yForPct(tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
                stroke={tick === 50 ? "#CBD5E1" : "#E2E8F0"}
                strokeDasharray="3 3"
              />
              <text
                x={padL - 8}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#64748B"
                fontFamily="monospace"
              >
                {tick}%
              </text>
            </g>
          );
        })}

        {validSeries.length > 1 ? (
          <>
            <polyline
              fill="none"
              stroke="#E11D48"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={tacticalPoints}
            />
            <polyline
              fill="none"
              stroke="#D97706"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={executionPoints}
            />
          </>
        ) : null}

        {validSeries.map((pt, idx) => (
          <g key={pt.bout_id}>
            <circle cx={xForIdx(idx)} cy={yForPct(pt.tactical_pct)} r="4" fill="#E11D48">
              <title>{`${pt.label} · Tactical: ${pt.tactical_pct}% (${pt.tactical})`}</title>
            </circle>
            <circle cx={xForIdx(idx)} cy={yForPct(pt.execution_pct)} r="4" fill="#D97706">
              <title>{`${pt.label} · Execution: ${pt.execution_pct}% (${pt.execution})`}</title>
            </circle>
          </g>
        ))}

        {validSeries.map((pt, idx) => {
          if (validSeries.length > 8 && idx !== 0 && idx !== validSeries.length - 1 && idx % 2 !== 0) {
            return null;
          }
          return (
            <text
              key={`x-${pt.bout_id}`}
              x={xForIdx(idx)}
              y={height - 6}
              textAnchor="middle"
              fontSize="10"
              fill="#64748B"
              fontFamily="monospace"
            >
              {pt.bout_date.slice(5)}
            </text>
          );
        })}
      </svg>

      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-rose-50 border border-rose-200 px-2.5 py-0.5 rounded-md">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-600" />
          Tactical %
        </span>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-md">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-600" />
          Execution %
        </span>
      </div>
    </div>
  );
}
