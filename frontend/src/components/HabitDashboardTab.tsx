import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, SlidersHorizontal } from "lucide-react";
import { getDashboardMetrics } from "../api";
import {
  buildFencerOptions,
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
  insightsCache: Record<string, DashboardMetrics>;
  onUpdateInsightsCache: (key: string, data: DashboardMetrics) => void;
}

export function buildInsightsCacheKey(
  fencer: string,
  timeframe: "recent" | "30d" | "season" | "all",
  opponentHandedness: "all" | "Right" | "Left",
  tournament: string,
  boutType: "all" | "pool" | "de",
  boutOutcome: "all" | "wins" | "losses"
): string {
  return `${fencer}|${timeframe}|${opponentHandedness}|${tournament}|${boutType}|${boutOutcome}`;
}

const TIMEFRAMES: { value: "recent" | "30d" | "season" | "all"; label: string; shortLabel: string }[] = [
  { value: "recent", label: "Last", shortLabel: "Last" },
  { value: "30d", label: "30d", shortLabel: "30d" },
  { value: "season", label: "Season", shortLabel: "Season" },
  { value: "all", label: "All Time", shortLabel: "All" },
];

export function HabitDashboardTab({
  fencers,
  insightsCache,
  onUpdateInsightsCache,
}: HabitDashboardTabProps) {
  const fencerOptions = useMemo(() => buildFencerOptions(fencers), [fencers]);

  const [selectedFencer, setSelectedFencer] = useState<string>(() => {
    try {
      const saved = window.sessionStorage.getItem("kf_fencer_dashboard");
      if (saved && fencerOptions.some((opt) => opt.value === saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return fencerOptions[0]?.value ?? "Natalie Kim";
  });

  useEffect(() => {
    if (fencerOptions.length > 0 && !fencerOptions.some((opt) => opt.value === selectedFencer)) {
      setSelectedFencer(fencerOptions[0].value);
    }
  }, [fencerOptions, selectedFencer]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem("kf_fencer_dashboard", selectedFencer);
    } catch {
      // ignore storage errors
    }
  }, [selectedFencer]);
  const [timeframe, setTimeframe] = useState<"recent" | "30d" | "season" | "all">("recent");
  const [selectedTournament, setSelectedTournament] = useState<string>("");
  const [opponentHandedness, setOpponentHandedness] = useState<"all" | "Right" | "Left">("all");
  const [boutType, setBoutType] = useState<"all" | "pool" | "de">("all");
  const [boutOutcome, setBoutOutcome] = useState<"all" | "wins" | "losses">("all");
  const [showFilters, setShowFilters] = useState<boolean>(false);

  const cacheKey = buildInsightsCacheKey(
    selectedFencer,
    timeframe,
    opponentHandedness,
    selectedTournament,
    boutType,
    boutOutcome
  );
  const cachedMetrics = insightsCache[cacheKey] ?? null;
  const [fetchedMetrics, setFetchedMetrics] = useState<DashboardMetrics | null>(cachedMetrics);
  const [loading, setLoading] = useState<boolean>(!cachedMetrics);

  useEffect(() => {
    let active = true;
    const hasCached = Boolean(insightsCache[cacheKey]);
    if (hasCached) {
      setFetchedMetrics(insightsCache[cacheKey]);
      setLoading(false);
    } else {
      setLoading(true);
    }
    getDashboardMetrics(
      selectedFencer,
      timeframe,
      opponentHandedness,
      selectedTournament || undefined,
      boutType,
      boutOutcome
    )
      .then((data) => {
        if (active) {
          setFetchedMetrics(data);
          onUpdateInsightsCache(cacheKey, data);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cacheKey, selectedFencer, timeframe, opponentHandedness, selectedTournament, boutType, boutOutcome, onUpdateInsightsCache]);

  const metrics = cachedMetrics ?? fetchedMetrics;

  const maxHabitError = Math.max(1, ...(metrics?.habit_errors.map((h) => h.count) ?? [1]));
  const maxPositive = Math.max(1, ...(metrics?.positive_habits.map((h) => h.count) ?? [1]));
  const availableTournaments = metrics?.available_tournaments ?? [];
  const mostRecentTournament = availableTournaments[0] ?? null;
  const tournamentSelectValue =
    selectedTournament || (timeframe === "recent" && mostRecentTournament ? mostRecentTournament : "");
  const activeFilterCount =
    (selectedTournament ? 1 : 0) +
    (opponentHandedness !== "all" ? 1 : 0) +
    (boutType !== "all" ? 1 : 0) +
    (boutOutcome !== "all" ? 1 : 0);

  return (
    <div className="space-y-3 [&>*:nth-child(2)]:!mt-0">
      {/* Sticky Single-Row Filter Bar + Collapsible Filters Drawer */}
      <section className="sticky top-14 z-20 -mx-4 sm:-mx-6 -mt-5 sm:-mt-6 px-4 sm:px-6 py-3 bg-[#131A2D]/95 backdrop-blur space-y-2.5">
        <div className="flex items-center justify-between gap-1.5 sm:gap-2">
          {/* Compact Fencer Toggle */}
          <div
            role="radiogroup"
            aria-label="Filter by fencer"
            className="h-9 inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 shrink-0"
          >
            {fencerOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selectedFencer === opt.value}
                onClick={() => {
                  setSelectedFencer(opt.value);
                  setSelectedTournament("");
                }}
                className={`h-full px-3 sm:px-3.5 inline-flex items-center justify-center rounded-lg text-xs font-bold whitespace-nowrap transition ${
                  selectedFencer === opt.value
                    ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                    : "text-slate-200 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Compact Time Window Toggle */}
          <div className="h-9 inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 min-w-0 overflow-x-auto">
            {TIMEFRAMES.map((tf) => {
              const isActive = !selectedTournament && timeframe === tf.value;
              return (
                <button
                  key={tf.value}
                  type="button"
                  onClick={() => {
                    setSelectedTournament("");
                    setTimeframe(tf.value);
                  }}
                  className={`h-full px-2 sm:px-3 inline-flex items-center justify-center rounded-lg text-[11px] sm:text-xs font-bold whitespace-nowrap transition ${
                    isActive
                      ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                      : "text-slate-200 hover:text-white"
                  }`}
                >
                  <span className="sm:hidden">{tf.shortLabel}</span>
                  <span className="hidden sm:inline">{tf.label}</span>
                </button>
              );
            })}
          </div>

          {/* Filters Toggle Button */}
          <button
            type="button"
            aria-label="Toggle filters"
            aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}
            className={`h-9 shrink-0 inline-flex items-center justify-center gap-1 rounded-xl border px-3 text-xs font-semibold transition ${
              showFilters || activeFilterCount > 0
                ? "border-pink-400/60 bg-white text-[#131A2D] ring-2 ring-pink-500/35"
                : "border-white/15 bg-white/10 text-slate-100 hover:bg-white/15"
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Filters</span>
            {activeFilterCount > 0 ? (
              <span className="font-mono text-[10px] bg-pink-500 text-white px-1.5 rounded-full">
                {activeFilterCount}
              </span>
            ) : null}
            {showFilters ? (
              <ChevronUp className="w-3.5 h-3.5 hidden sm:inline" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 hidden sm:inline" />
            )}
          </button>
        </div>

        {showFilters ? (
          <div className="pt-2.5 border-t border-white/10 flex flex-col md:flex-row md:items-center gap-2.5 md:gap-3">
            {availableTournaments.length > 0 ? (
              <div className="flex items-center gap-2 min-w-0 md:flex-1 md:max-w-xs">
                <label
                  htmlFor="insights-tournament-filter"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 shrink-0"
                >
                  Tournament
                </label>
                <select
                  id="insights-tournament-filter"
                  aria-label="Filter by tournament"
                  value={tournamentSelectValue}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedTournament(
                      timeframe === "recent" && val === mostRecentTournament ? "" : val
                    );
                  }}
                  className={`h-8 flex-1 min-w-0 rounded-xl border px-2.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-pink-400 ${
                    selectedTournament
                      ? "border-pink-400/60 bg-white text-[#131A2D] ring-2 ring-pink-500/35"
                      : "border-white/20 bg-white text-slate-900"
                  }`}
                >
                  {timeframe !== "recent" ? (
                    <option value="">All Tournaments</option>
                  ) : null}
                  {availableTournaments.map((tName, idx) => (
                    <option key={tName} value={tName}>
                      {idx === 0 ? `${tName} (Most Recent)` : tName}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="flex items-center justify-between md:justify-start gap-1.5 sm:gap-2 overflow-x-auto md:shrink-0">
              <div
                role="radiogroup"
                aria-label="Filter by opponent handedness"
                className="inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 shrink-0"
              >
                {(
                  [
                    { value: "all", label: "All" },
                    { value: "Right", label: "RH" },
                    { value: "Left", label: "LH" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={opponentHandedness === opt.value}
                    onClick={() => setOpponentHandedness(opt.value)}
                    className={`h-7 px-2 sm:px-2.5 rounded-lg text-[11px] sm:text-xs font-bold whitespace-nowrap transition ${
                      opponentHandedness === opt.value
                        ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                        : "text-slate-200 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div
                role="radiogroup"
                aria-label="Filter by bout type"
                className="inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 shrink-0"
              >
                {(
                  [
                    { value: "all", label: "All" },
                    { value: "pool", label: "Pool" },
                    { value: "de", label: "DE" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={boutType === opt.value}
                    onClick={() => setBoutType(opt.value)}
                    className={`h-7 px-2 sm:px-2.5 rounded-lg text-[11px] sm:text-xs font-bold whitespace-nowrap transition ${
                      boutType === opt.value
                        ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                        : "text-slate-200 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div
                role="radiogroup"
                aria-label="Filter by bout outcome"
                className="inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 shrink-0"
              >
                {(
                  [
                    { value: "all", label: "All" },
                    { value: "wins", label: "Wins" },
                    { value: "losses", label: "Losses" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={boutOutcome === opt.value}
                    onClick={() => setBoutOutcome(opt.value)}
                    className={`h-7 px-2 sm:px-2.5 rounded-lg text-[11px] sm:text-xs font-bold whitespace-nowrap transition ${
                      boutOutcome === opt.value
                        ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                        : "text-slate-200 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {activeFilterCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTournament("");
                    setOpponentHandedness("all");
                    setBoutType("all");
                    setBoutOutcome("all");
                  }}
                  className="ml-auto text-xs font-semibold text-slate-600 hover:text-slate-950 underline underline-offset-2"
                >
                  Reset filters
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      {loading || !metrics ? (
        <div className="bg-white border border-strip-hairline rounded-2xl p-12 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading fencing insights...
        </div>
      ) : metrics.summary.bouts_count === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-sm text-slate-500">
          No bouts found for <span className="font-semibold text-slate-800">{metrics.fencer_name}</span>
          {selectedTournament ? ` in ${selectedTournament}` : " in this filter"}.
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

          {/* 2c. Momentum & Clutch Splits (DE bouts only) */}
          {metrics.momentum_stats &&
          (metrics.momentum_stats.ahead.total +
            metrics.momentum_stats.tied.total +
            metrics.momentum_stats.trailing.total) > 0 ? (
            <MomentumClutchStats stats={metrics.momentum_stats} />
          ) : null}
        </>
      )}
    </div>
  );
}
