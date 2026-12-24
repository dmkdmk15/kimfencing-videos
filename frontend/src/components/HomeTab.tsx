import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  ChevronRight,
  Film,
  PlusCircle,
  Search,
  Users,
  X,
} from "lucide-react";
import { listBouts, listScoutingReports } from "../api";
import {
  buildFencerOptions,
  type AnalysisJob,
  type BoutSummary,
  type Fencer,
  type OpponentSummary,
} from "../types";

interface HomeTabProps {
  fencers: Fencer[];
  opponents: OpponentSummary[];
  jobs: AnalysisJob[];
  onNavigateTab: (tab: "library" | "dossiers" | "dashboard" | "submit") => void;
  onOpenOpponent: (opponentId: number, fencerName?: string) => void;
}

const ACTIVE_JOB_STATUSES = new Set([
  "downloading",
  "downloaded",
  "compressing",
  "analyzing",
  "updating_dossier",
]);

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function HomeTab({
  fencers,
  opponents,
  jobs,
  onNavigateTab,
  onOpenOpponent,
}: HomeTabProps) {
  const [selectedFencer, setSelectedFencer] = useState<string>("all");
  const [allBouts, setAllBouts] = useState<BoutSummary[]>([]);
  const [allScoutingReports, setAllScoutingReports] = useState<OpponentSummary[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [lookupQuery, setLookupQuery] = useState("");

  const fencerOptions = useMemo(() => buildFencerOptions(fencers), [fencers]);

  // Fetch all bouts & scouting reports once (and refresh silently when data changes)
  // so switching All / Natalie / Rylie updates every tile instantaneously without flashing.
  useEffect(() => {
    let active = true;
    Promise.all([
      listBouts({ fencer: "all" }).catch(() => [] as BoutSummary[]),
      listScoutingReports("all").catch(() => [] as OpponentSummary[]),
    ]).then(([boutRows, reportRows]) => {
      if (!active) return;
      setAllBouts(boutRows);
      setAllScoutingReports(reportRows);
      setInitialLoading(false);
    });
    return () => {
      active = false;
    };
  }, [opponents.length]);

  const normalizedSelected = selectedFencer.toLowerCase();

  const filteredBouts = useMemo(() => {
    if (selectedFencer === "all") return allBouts;
    return allBouts.filter(
      (b) => b.fencer_name.trim().toLowerCase() === normalizedSelected
    );
  }, [allBouts, selectedFencer, normalizedSelected]);

  const totalTouches = useMemo(
    () =>
      filteredBouts.reduce(
        (sum, b) => sum + (b.touches_for || 0) + (b.touches_against || 0),
        0
      ),
    [filteredBouts]
  );

  const addedLast30Days = useMemo(() => {
    const cutoff = Date.now() - THIRTY_DAYS_MS;
    return filteredBouts.filter((b) => {
      const ts = Date.parse(b.created_at);
      return !Number.isNaN(ts) && ts >= cutoff;
    }).length;
  }, [filteredBouts]);

  const activeJobs = useMemo(
    () =>
      jobs.filter((j) => {
        if (!ACTIVE_JOB_STATUSES.has(j.status)) return false;
        if (selectedFencer === "all") return true;
        return (j.metadata?.fencer_name || "").trim().toLowerCase() === normalizedSelected;
      }),
    [jobs, selectedFencer, normalizedSelected]
  );

  const sortedReports = useMemo(() => {
    const source =
      allScoutingReports.length > 0
        ? selectedFencer === "all"
          ? allScoutingReports
          : allScoutingReports.filter(
              (r) => (r.fencer_name || "").trim().toLowerCase() === normalizedSelected
            )
        : selectedFencer === "all"
          ? opponents
          : [];
    return [...source].sort((a, b) => {
      const aDate = a.dossier_updated_at || a.last_bout_date || "";
      const bDate = b.dossier_updated_at || b.last_bout_date || "";
      return bDate.localeCompare(aDate);
    });
  }, [allScoutingReports, opponents, selectedFencer, normalizedSelected]);

  const uniqueOpponentCount = useMemo(() => {
    const ids = new Set(sortedReports.map((r) => r.id));
    return ids.size;
  }, [sortedReports]);

  const lookupMatches = useMemo(() => {
    const q = lookupQuery.trim().toLowerCase();
    const seen = new Set<string>();
    const deduped: OpponentSummary[] = [];
    for (const r of sortedReports) {
      const key = `${r.id}::${r.fencer_name ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!q || r.name.toLowerCase().includes(q)) {
        deduped.push(r);
      }
    }
    return deduped.slice(0, q ? 6 : 4);
  }, [sortedReports, lookupQuery]);

  function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    const first = lookupMatches[0];
    if (first) {
      onOpenOpponent(
        first.id,
        first.fencer_name ?? (selectedFencer !== "all" ? selectedFencer : undefined)
      );
    } else {
      onNavigateTab("dossiers");
    }
  }

  return (
    <div className="space-y-4 max-w-2xl mx-auto">
      {/* Header row: Dashboard title + Fencer scope pills */}
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-extrabold tracking-tight text-white">Dashboard</h1>
        <div
          role="group"
          aria-label="Filter dashboard metrics by fencer"
          className="inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-1 gap-0.5 shrink-0"
        >
          <button
            type="button"
            onClick={() => setSelectedFencer("all")}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition ${
              selectedFencer === "all"
                ? "bg-white text-[#131A2D] shadow-sm"
                : "text-slate-200 hover:text-white"
            }`}
          >
            All
          </button>
          {fencerOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setSelectedFencer(opt.value)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition ${
                selectedFencer === opt.value
                  ? "bg-white text-[#131A2D] shadow-sm"
                  : "text-slate-200 hover:text-white"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* 2x2 Launchpad Tiles */}
      <div className="grid grid-cols-2 gap-3">
        {/* 1. Bout Library */}
        <button
          type="button"
          onClick={() => onNavigateTab("library")}
          className="group bg-white rounded-2xl p-4 min-h-[132px] flex flex-col justify-between text-left border border-white/10 shadow-md hover:shadow-lg active:scale-[0.98] transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-800 flex items-center justify-center shrink-0">
              <Film className="w-5 h-5" />
            </div>
            <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-slate-500 transition mt-0.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-extrabold text-slate-900 tracking-tight">
              Bout Library
            </div>
            <div className="font-mono text-xl font-bold text-slate-900 mt-1 leading-tight tabular-nums">
              {initialLoading ? "…" : filteredBouts.length}
              <span className="font-sans text-xs font-semibold text-slate-500 ml-1">
                {filteredBouts.length === 1 ? "bout" : "bouts"}
              </span>
            </div>
          </div>
        </button>

        {/* 2. Scouting */}
        <button
          type="button"
          onClick={() => onNavigateTab("dossiers")}
          className="group bg-white rounded-2xl p-4 min-h-[132px] flex flex-col justify-between text-left border border-white/10 shadow-md hover:shadow-lg active:scale-[0.98] transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="w-10 h-10 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-slate-500 transition mt-0.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-extrabold text-slate-900 tracking-tight">
              Scouting
            </div>
            <div className="font-mono text-xl font-bold text-slate-900 mt-1 leading-tight tabular-nums">
              {initialLoading ? "…" : uniqueOpponentCount}
              <span className="font-sans text-xs font-semibold text-slate-500 ml-1">
                {uniqueOpponentCount === 1 ? "opponent" : "opponents"}
              </span>
            </div>
          </div>
        </button>

        {/* 3. Insights */}
        <button
          type="button"
          onClick={() => onNavigateTab("dashboard")}
          className="group bg-white rounded-2xl p-4 min-h-[132px] flex flex-col justify-between text-left border border-white/10 shadow-md hover:shadow-lg active:scale-[0.98] transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <BarChart3 className="w-5 h-5" />
            </div>
            <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-slate-500 transition mt-0.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-extrabold text-slate-900 tracking-tight">
              Insights
            </div>
            <div className="font-mono text-xl font-bold text-slate-900 mt-1 leading-tight tabular-nums">
              {initialLoading ? "…" : totalTouches}
              <span className="font-sans text-xs font-semibold text-slate-500 ml-1">
                {totalTouches === 1 ? "touch" : "touches"}
              </span>
            </div>
          </div>
        </button>

        {/* 4. Add Bouts */}
        <button
          type="button"
          onClick={() => onNavigateTab("submit")}
          className="group bg-white rounded-2xl p-4 min-h-[132px] flex flex-col justify-between text-left border border-white/10 shadow-md hover:shadow-lg active:scale-[0.98] transition"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="w-10 h-10 rounded-xl bg-pink-50 text-pink-700 flex items-center justify-center shrink-0">
              <PlusCircle className="w-5 h-5" />
            </div>
            {activeJobs.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-600 text-white text-[10px] font-bold px-2 py-0.5 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-200 animate-pulse" />
                {activeJobs.length} live
              </span>
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-slate-500 transition mt-0.5" />
            )}
          </div>
          <div className="mt-3">
            <div className="text-sm font-extrabold text-slate-900 tracking-tight">
              Add Bouts
            </div>
            <div className="font-mono text-xl font-bold text-slate-900 mt-1 leading-tight tabular-nums">
              {initialLoading ? "…" : addedLast30Days}
              <span className="font-sans text-xs font-semibold text-slate-500 ml-1">
                added in last 30 days
              </span>
            </div>
          </div>
        </button>
      </div>

      {/* Opponent Lookup Card */}
      <div className="rounded-2xl bg-white/10 border border-white/15 p-3.5 space-y-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
          Opponent Lookup
        </div>
        <form onSubmit={handleLookupSubmit} className="relative flex items-center">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
          <input
            type="text"
            value={lookupQuery}
            onChange={(e) => setLookupQuery(e.target.value)}
            placeholder="Search opponent scouting card…"
            aria-label="Search opponent scouting card"
            className="w-full rounded-xl bg-white pl-9 pr-8 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-400"
          />
          {lookupQuery ? (
            <button
              type="button"
              aria-label="Clear opponent search"
              onClick={() => setLookupQuery("")}
              className="absolute right-2.5 p-1 text-slate-400 hover:text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : null}
        </form>
        {lookupMatches.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {lookupMatches.map((opp) => (
              <button
                key={`${opp.id}-${opp.fencer_name ?? "all"}`}
                type="button"
                onClick={() =>
                  onOpenOpponent(
                    opp.id,
                    opp.fencer_name ?? (selectedFencer !== "all" ? selectedFencer : undefined)
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-[#a6b9dc]/20 hover:bg-[#a6b9dc]/30 border border-[#a6b9dc]/35 px-3 py-1.5 text-xs font-semibold text-slate-100 transition"
              >
                <span>{opp.name}</span>
                {selectedFencer === "all" && opp.fencer_name ? (
                  <span className="text-[10px] font-medium text-slate-300">
                    · {opp.fencer_name.split(" ")[0]}
                  </span>
                ) : opp.record_label ? (
                  <span className="font-mono text-[10px] text-slate-300">
                    {opp.record_label}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        ) : lookupQuery.trim() ? (
          <p className="text-xs text-slate-300 px-1">
            No matching opponents found.
          </p>
        ) : null}
      </div>
    </div>
  );
}
