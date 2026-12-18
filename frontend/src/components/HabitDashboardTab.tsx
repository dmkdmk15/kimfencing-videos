import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getDashboardMetrics } from "../api";
import {
  formatEnumLabel,
  getHabitDescription,
  STRIP_ZONES,
  type DashboardMetrics,
  type Fencer,
} from "../types";

interface HabitDashboardTabProps {
  fencers: Fencer[];
}

const TIMEFRAMES: { value: "30d" | "90d" | "season" | "all"; label: string }[] = [
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "season", label: "Season" },
  { value: "all", label: "All Time" },
];

const TREND_COLORS = ["#E11D48", "#0369A1", "#D97706", "#059669", "#475569"];

export function HabitDashboardTab({ fencers }: HabitDashboardTabProps) {
  const [selectedFencer, setSelectedFencer] = useState<string>(fencers[0]?.name ?? "all");
  const [timeframe, setTimeframe] = useState<"30d" | "90d" | "season" | "all">("all");
  const [opponentHandedness, setOpponentHandedness] = useState<"all" | "Right" | "Left">("all");
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [habitMode, setHabitMode] = useState<"errors" | "positive">("errors");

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
          <div className="flex items-center gap-2.5">
            <label htmlFor="dash-fencer" className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Fencer
            </label>
            <select
              id="dash-fencer"
              value={selectedFencer}
              onChange={(e) => setSelectedFencer(e.target.value)}
              className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
            >
              <option value="all">All Fencers</option>
              {fencers.map((f) => (
                <option key={f.id} value={f.name}>
                  {f.name}
                </option>
              ))}
            </select>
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

        <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-xl">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.value}
              type="button"
              onClick={() => setTimeframe(tf.value)}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition ${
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

          {/* 1. Habit Breakdown & Trend Over Time */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section className="lg:col-span-6 bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {habitMode === "errors"
                      ? "Recurring Habits Costing Touches"
                      : "Top Scoring Strengths"}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {habitMode === "errors"
                      ? "Most frequent habits leading to touches received"
                      : "Most reliable actions leading to touches scored"}
                  </p>
                </div>
                <div className="flex bg-slate-100 p-0.5 rounded-lg text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setHabitMode("errors")}
                    className={`px-2.5 py-1 rounded-md ${
                      habitMode === "errors" ? "bg-white text-rose-700 shadow-sm" : "text-slate-600"
                    }`}
                  >
                    Leaks
                  </button>
                  <button
                    type="button"
                    onClick={() => setHabitMode("positive")}
                    className={`px-2.5 py-1 rounded-md ${
                      habitMode === "positive" ? "bg-white text-emerald-700 shadow-sm" : "text-slate-600"
                    }`}
                  >
                    Strengths
                  </button>
                </div>
              </div>

              {habitMode === "errors" ? (
                metrics.habit_errors.length === 0 ? (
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
                )
              ) : metrics.positive_habits.length === 0 ? (
                <p className="text-sm text-slate-500 py-6 text-center">No scoring strengths recorded yet.</p>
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

            {/* Trend Over Time SVG Chart */}
            <section className="lg:col-span-6 bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Top Leaks Over Time</h3>
                <p className="text-xs text-slate-500">Touches received per bout for your most frequent leaks</p>
              </div>
              <HabitTrendSvgChart
                tags={metrics.top_error_tags}
                series={metrics.habit_trend_series}
              />
            </section>
          </div>

          {/* 2. Compact Horizontal Visual Strip Diagram */}
          <section className="bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Performance by Strip Zone
                </h3>
                <p className="text-xs text-slate-500">
                  Touches scored vs. received from your end line to your opponent&apos;s end line
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-semibold">
                <span className="inline-flex items-center gap-1.5 text-emerald-700">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" /> Touches Scored
                </span>
                <span className="inline-flex items-center gap-1.5 text-rose-700">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-600" /> Touches Received
                </span>
              </div>
            </div>

            {/* Horizontal Fencing Strip (Piste) Visual */}
            <div className="rounded-xl border border-slate-300 bg-slate-50 p-2 sm:p-3">
              <div className="grid grid-cols-5 divide-x divide-slate-300 rounded-lg overflow-hidden border border-slate-300 bg-white">
                {metrics.strip_zones.map((zone) => {
                  const meta = STRIP_ZONES.find((z) => z.value === zone.strip_zone);
                  const forPct = zone.total > 0 ? (zone.touches_for / zone.total) * 100 : 0;
                  const againstPct = zone.total > 0 ? (zone.touches_against / zone.total) * 100 : 0;
                  const isMiddle = zone.strip_zone === "middle";
                  const tintClass =
                    zone.total === 0
                      ? "bg-slate-50/70"
                      : zone.win_pct >= 55
                      ? "bg-emerald-50/60"
                      : zone.win_pct <= 45
                      ? "bg-rose-50/60"
                      : "bg-slate-50/50";

                  return (
                    <div
                      key={zone.strip_zone}
                      className={`relative px-1.5 py-2.5 sm:px-3 sm:py-3 text-center flex flex-col justify-between gap-1.5 ${tintClass}`}
                    >
                      {isMiddle ? (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 left-1/2 w-px border-l border-dashed border-slate-300"
                        />
                      ) : null}

                      <p className="relative z-10 text-[10px] sm:text-xs font-bold text-slate-800 leading-tight truncate">
                        <span className="sm:hidden">{meta?.shortLabel ?? formatEnumLabel(zone.strip_zone)}</span>
                        <span className="hidden sm:inline">{meta?.label ?? formatEnumLabel(zone.strip_zone)}</span>
                      </p>

                      <div className="relative z-10">
                        <p className="font-mono text-sm sm:text-lg font-bold text-slate-900 tabular-nums">
                          {zone.total > 0 ? `${zone.win_pct}%` : "—"}
                        </p>
                        <p className="font-mono text-[10px] sm:text-[11px] text-slate-600 tabular-nums">
                          {zone.touches_for}–{zone.touches_against}
                        </p>
                      </div>

                      <div className="relative z-10 h-2 rounded-full bg-slate-200 overflow-hidden flex">
                        <div className="bg-emerald-600 h-full" style={{ width: `${forPct}%` }} />
                        <div className="bg-rose-600 h-full" style={{ width: `${againstPct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-between text-[10px] font-medium text-slate-400 px-1 mt-1.5">
                <span>← Own End Line</span>
                <span>Center Line</span>
                <span>Opponent End Line →</span>
              </div>
            </div>
          </section>

          {/* 3. Tactical vs Execution Error Ratio Over Time */}
          <section className="bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Tactical vs. Execution Errors
                </h3>
                <p className="text-xs text-slate-500">
                  Wrong plan or timing (Tactical) vs. right read with a missed finish or parry (Execution)
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                <span className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-800 font-semibold">
                  Tactical {metrics.error_type_totals.tactical_pct}% ({metrics.error_type_totals.tactical})
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 font-semibold">
                  Execution {metrics.error_type_totals.execution_pct}% ({metrics.error_type_totals.execution})
                </span>
                {metrics.error_type_totals.both > 0 ? (
                  <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-semibold">
                    Both {metrics.error_type_totals.both_pct}% ({metrics.error_type_totals.both})
                  </span>
                ) : null}
              </div>
            </div>

            {metrics.error_ratio_series.length === 0 ? (
              <p className="text-sm text-slate-500 py-4 text-center">No bout timeline data available.</p>
            ) : (
              <div className="space-y-2.5">
                {metrics.error_ratio_series.map((row) => (
                  <div key={row.bout_id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-medium text-slate-800 truncate">{row.label}</span>
                      <span className="font-mono text-slate-600 shrink-0 tabular-nums">
                        T:{row.tactical} · E:{row.execution}
                        {row.both > 0 ? ` · B:${row.both}` : ""}
                      </span>
                    </div>
                    <div className="h-3 rounded-full bg-slate-100 overflow-hidden flex">
                      <div
                        className="bg-rose-600 h-full"
                        style={{ width: `${row.tactical_pct}%` }}
                        title={`Tactical: ${row.tactical}`}
                      />
                      <div
                        className="bg-amber-500 h-full"
                        style={{ width: `${row.execution_pct}%` }}
                        title={`Execution: ${row.execution}`}
                      />
                      <div
                        className="bg-slate-600 h-full"
                        style={{ width: `${row.both_pct}%` }}
                        title={`Both: ${row.both}`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

interface HabitTrendSvgChartProps {
  tags: string[];
  series: DashboardMetrics["habit_trend_series"];
}

function HabitTrendSvgChart({ tags, series }: HabitTrendSvgChartProps) {
  if (tags.length === 0 || series.length === 0) {
    return (
      <div className="h-48 rounded-xl border border-dashed border-slate-200 flex items-center justify-center text-xs text-slate-500">
        No trend points yet for recurring habit errors.
      </div>
    );
  }

  const width = 460;
  const height = 180;
  const padL = 28;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxY = Math.max(
    2,
    ...series.flatMap((pt) => tags.map((tag) => pt.counts[tag] ?? 0))
  );

  const xForIdx = (idx: number) =>
    series.length === 1
      ? padL + plotW / 2
      : padL + (idx / (series.length - 1)) * plotW;

  const yForVal = (val: number) => padT + plotH - (val / maxY) * plotH;

  return (
    <div className="space-y-3">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-44 overflow-visible"
        role="img"
        aria-label="Habit error trends over time"
      >
        {[0, Math.ceil(maxY / 2), maxY].map((tick) => {
          const y = yForVal(tick);
          return (
            <g key={tick}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#E2E8F0" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="10" fill="#64748B" fontFamily="monospace">
                {tick}
              </text>
            </g>
          );
        })}

        {tags.map((tag, tagIdx) => {
          const color = TREND_COLORS[tagIdx % TREND_COLORS.length];
          const points = series
            .map((pt, idx) => `${xForIdx(idx)},${yForVal(pt.counts[tag] ?? 0)}`)
            .join(" ");
          return (
            <g key={tag}>
              {series.length > 1 ? (
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={points}
                />
              ) : null}
              {series.map((pt, idx) => (
                <circle
                  key={`${tag}-${pt.bout_id}`}
                  cx={xForIdx(idx)}
                  cy={yForVal(pt.counts[tag] ?? 0)}
                  r="3.5"
                  fill={color}
                />
              ))}
            </g>
          );
        })}

        {series.map((pt, idx) => {
          if (series.length > 6 && idx !== 0 && idx !== series.length - 1 && idx % 2 !== 0) {
            return null;
          }
          return (
            <text
              key={pt.bout_id}
              x={xForIdx(idx)}
              y={height - 6}
              textAnchor="middle"
              fontSize="9"
              fill="#64748B"
              fontFamily="monospace"
            >
              {pt.bout_date.slice(5)}
            </text>
          );
        })}
      </svg>

      <div className="flex flex-wrap gap-2">
        {tags.map((tag, idx) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-md"
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: TREND_COLORS[idx % TREND_COLORS.length] }}
            />
            {formatEnumLabel(tag)}
          </span>
        ))}
      </div>
    </div>
  );
}
