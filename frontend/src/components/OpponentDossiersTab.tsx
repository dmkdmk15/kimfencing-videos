import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  Mail,
  Search,
  Target,
  X,
} from "lucide-react";
import {
  emailScoutingReport,
  getOpponentScoutingCard,
} from "../api";
import {
  buildFencerOptions,
  cleanProseText,
  formatEnumLabel,
  type Fencer,
  type OpponentScoutingCard,
  type OpponentSummary,
} from "../types";
import { MomentumClutchStats } from "./MomentumClutchStats";
import { PhasePerformance } from "./PhasePerformance";
import { StripZonePerformance } from "./StripZonePerformance";

interface OpponentDossiersTabProps {
  fencers: Fencer[];
  opponents: OpponentSummary[];
  scoutingReports: OpponentSummary[];
  scoutingReportsLoaded: boolean;
  userEmail: string;
  selectedOpponentId: number | null;
  selectedOpponentFencer: string | null;
  onSelectOpponent: (opponentId: number | null, fencerName?: string | null) => void;
  onOpenBout: (boutId: string) => void;
  onRefreshOpponents: () => Promise<void>;
}

function parseOpponentName(fullName: string): { last: string; firstMiddle: string; display: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    const single = parts[0] ?? fullName.trim();
    return { last: single, firstMiddle: "", display: single };
  }
  const last = parts[parts.length - 1];
  const firstMiddle = parts.slice(0, -1).join(" ");
  return { last, firstMiddle, display: `${last}, ${firstMiddle}` };
}

function getH2hPillClass(recordLabel: string): string {
  const [wStr, lStr] = (recordLabel || "0-0").split("-");
  const wins = Number.parseInt(wStr ?? "0", 10) || 0;
  const losses = Number.parseInt(lStr ?? "0", 10) || 0;
  if (wins > losses) return "bg-emerald-100 text-emerald-800";
  if (wins < losses) return "bg-rose-100 text-rose-800";
  if (wins > 0) return "bg-amber-100 text-amber-800";
  return "bg-slate-100 text-slate-700";
}

function formatScoutingCardForClipboard(card: OpponentScoutingCard): string {
  const { opponent, dossier, top_tendencies, bouts } = card;
  const lines: string[] = [
    `SCOUTING REPORT: ${opponent.name} (${opponent.handedness}-Handed Foil)${
      opponent.fencer_name ? ` — For ${opponent.fencer_name}` : ""
    }`,
    `H2H Record: ${opponent.record_label} across ${opponent.bouts_count} bout(s)`,
    "",
  ];
  if (dossier) {
    lines.push("PROFILE:");
    lines.push(cleanProseText(dossier.opponent_style_profile));
    lines.push("");
    lines.push("REMATCH GAME PLAN (CUES):");
    dossier.rematch_game_plan.forEach((cue, i) => {
      lines.push(
        `${i + 1}. [${formatEnumLabel(cue.strip_zone)}] ${cleanProseText(cue.cue_title)} — ${cleanProseText(cue.execution_detail)}`
      );
    });
    lines.push("");
    lines.push("WHAT WORKED PREVIOUSLY:");
    dossier.what_has_worked.forEach((w) => lines.push(`- ${cleanProseText(w)}`));
    lines.push("");
    lines.push("HOW THEY ADJUSTED:");
    lines.push(cleanProseText(dossier.evolution_and_adjustments));
    lines.push("");
    lines.push("TRAPS TO AVOID:");
    dossier.traps_to_avoid.forEach((t) => lines.push(`- ${cleanProseText(t)}`));
  }
  if (top_tendencies.length > 0) {
    lines.push("");
    lines.push(
      `TOP TENDENCIES: ${top_tendencies.map((t) => `${formatEnumLabel(t.tag)} (${t.count})`).join(", ")}`
    );
  }
  if (bouts.length > 0) {
    lines.push("");
    lines.push("LOGGED BOUTS:");
    bouts.forEach((b) => {
      lines.push(
        `- ${b.bout_date} | ${b.fencer_name} | ${b.tournament_event} (${b.final_score || `${b.touches_for}-${b.touches_against}`})`
      );
    });
  }
  return lines.join("\n");
}

function formatFirstName(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return "";
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

export function OpponentDossiersTab({
  fencers,
  scoutingReports,
  scoutingReportsLoaded,
  selectedOpponentId,
  selectedOpponentFencer,
  onSelectOpponent,
  onOpenBout,
}: OpponentDossiersTabProps) {
  const fencerFilterOptions = useMemo(() => {
    const base = buildFencerOptions(fencers);
    if (base.length <= 1) return base;
    return [
      ...base,
      { value: "", label: base.length === 2 ? "Both" : "All" },
    ];
  }, [fencers]);

  const [searchQuery, setSearchQuery] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [fencerFilter, setFencerFilter] = useState<string>(() => {
    try {
      const saved = window.sessionStorage.getItem("kf_fencer_dossiers");
      if (saved !== null && (saved === "" || fencerFilterOptions.some((o) => o.value === saved))) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return "";
  });

  useEffect(() => {
    if (
      fencerFilter !== "" &&
      fencerFilterOptions.length > 0 &&
      !fencerFilterOptions.some((o) => o.value === fencerFilter)
    ) {
      setFencerFilter("");
    }
  }, [fencerFilterOptions, fencerFilter]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem("kf_fencer_dossiers", fencerFilter);
    } catch {
      // ignore storage errors
    }
  }, [fencerFilter]);
  const [handednessFilter, setHandednessFilter] = useState<"" | "Right" | "Left">("");
  const [card, setCard] = useState<OpponentScoutingCard | null>(null);
  const [loadingCard, setLoadingCard] = useState(false);
  const [copied, setCopied] = useState(false);

  const filteredOpponents = useMemo(() => {
    const fLower = fencerFilter.trim().toLowerCase();
    const q = searchQuery.trim().toLowerCase();
    return scoutingReports
      .filter((opp) => {
        if (!opp.dossier_updated_at) return false;
        if (fLower && (opp.fencer_name || "").trim().toLowerCase() !== fLower) return false;
        if (handednessFilter && opp.handedness !== handednessFilter) return false;
        if (q) {
          const parsed = parseOpponentName(opp.name);
          const matchesRaw = opp.name.toLowerCase().includes(q);
          const matchesFormatted = parsed.display.toLowerCase().includes(q);
          if (!matchesRaw && !matchesFormatted) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const pa = parseOpponentName(a.name);
        const pb = parseOpponentName(b.name);
        const lastCmp = pa.last.localeCompare(pb.last, undefined, { sensitivity: "base" });
        if (lastCmp !== 0) return lastCmp;
        const firstCmp = pa.firstMiddle.localeCompare(pb.firstMiddle, undefined, { sensitivity: "base" });
        if (firstCmp !== 0) return firstCmp;
        return (a.fencer_name || "").localeCompare(b.fencer_name || "", undefined, { sensitivity: "base" });
      });
  }, [scoutingReports, fencerFilter, searchQuery, handednessFilter]);

  useEffect(() => {
    if (!selectedOpponentId) {
      setCard(null);
      return;
    }
    let active = true;
    setLoadingCard(true);
    setCopied(false);
    getOpponentScoutingCard(selectedOpponentId, selectedOpponentFencer || undefined)
      .then((res) => {
        if (active) setCard(res);
      })
      .finally(() => {
        if (active) setLoadingCard(false);
      });
    return () => {
      active = false;
    };
  }, [selectedOpponentId, selectedOpponentFencer]);

  async function handleCopyCard() {
    if (!card) return;
    const text = formatScoutingCardForClipboard(card);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback textarea copy
      const el = document.createElement("textarea");
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    }
  }

  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailStatus, setEmailStatus] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  async function handleEmailScoutingReport() {
    if (!card) return;
    setSendingEmail(true);
    setEmailStatus(null);
    setEmailError(null);
    try {
      const res = await emailScoutingReport(card.opponent.id, card.opponent.fencer_name || undefined);
      setEmailStatus(`HTML Scouting Report emailed to ${res.sent_to}!`);
      window.setTimeout(() => setEmailStatus(null), 5000);
    } catch (err) {
      setEmailError(err instanceof Error ? err.message : "Could not send email.");
    } finally {
      setSendingEmail(false);
    }
  }

  if (selectedOpponentId) {
    return (
      <div className="space-y-4">
        <section className="sticky top-14 z-20 -mx-4 sm:-mx-6 -mt-5 sm:-mt-6 px-4 sm:px-6 py-3 bg-[#131A2D]/95 backdrop-blur border-b border-white/10">
          <div className="flex items-center justify-between gap-1.5 sm:gap-2 flex-nowrap">
            <button
              type="button"
              onClick={() => onSelectOpponent(null, null)}
              className="h-10 inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border border-slate-200 bg-white px-3 sm:px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>Directory</span>
            </button>

            {card ? (
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <button
                  type="button"
                  disabled={sendingEmail}
                  onClick={() => void handleEmailScoutingReport()}
                  className="h-10 inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border border-slate-200 bg-white px-3 sm:px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                >
                  {sendingEmail ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-600 shrink-0" />
                  ) : (
                    <Mail className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                  )}
                  <span>{sendingEmail ? "Sending..." : "Email"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyCard()}
                  className="h-10 inline-flex items-center gap-1 sm:gap-1.5 rounded-xl border border-slate-600 bg-slate-800 px-3 sm:px-3.5 text-xs font-semibold text-white hover:bg-slate-700 whitespace-nowrap"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{copied ? "Copied!" : "Copy"}</span>
                </button>
              </div>
            ) : null}
          </div>
        </section>

        {emailStatus ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900 flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{emailStatus}</span>
          </div>
        ) : null}
        {emailError ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800">
            {emailError}
          </div>
        ) : null}

        {loadingCard || !card ? (
          <div className="bg-white border border-strip-hairline rounded-2xl p-12 flex items-center justify-center text-slate-500 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" /> Loading scouting report...
          </div>
        ) : (
          <article className="bg-white border border-strip-hairline rounded-2xl p-5 sm:p-7 shadow-sm space-y-6 max-w-3xl mx-auto">
            {/* 1. Profile Header */}
            <header className="border-b border-slate-200 pb-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider bg-slate-900 text-white px-2 py-0.5 rounded">
                      {card.opponent.handedness}-Handed Foil
                    </span>
                    {card.opponent.fencer_name ? (
                      <span className="text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200 px-2 py-0.5 rounded">
                        For {formatFirstName(card.opponent.fencer_name)}
                      </span>
                    ) : null}
                    <span className="font-mono text-xs font-semibold text-slate-600">
                      {card.opponent.bouts_count} bout(s) logged
                    </span>
                  </div>
                  <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 mt-1.5">
                    {card.opponent.name}
                  </h2>
                  {card.opponent.available_fencers && card.opponent.available_fencers.length > 1 ? (
                    <div className="mt-2 inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                      {card.opponent.available_fencers.map((fname) => {
                        const active =
                          (card.opponent.fencer_name || "").toLowerCase() === fname.toLowerCase();
                        return (
                          <button
                            key={fname}
                            type="button"
                            onClick={() => onSelectOpponent(card.opponent.id, fname)}
                            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition ${
                              active
                                ? "bg-white text-slate-900 shadow-sm"
                                : "text-slate-600 hover:text-slate-900"
                            }`}
                          >
                            {formatFirstName(fname)}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:flex-col sm:items-end sm:gap-1 shrink-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Head-to-Head
                  </p>
                  <span
                    className={`inline-block font-mono text-base sm:text-xl font-bold tabular-nums px-2.5 py-0.5 sm:px-3 sm:py-1 rounded-xl whitespace-nowrap ${getH2hPillClass(
                      card.opponent.record_label
                    )}`}
                  >
                    {card.opponent.record_label}
                  </span>
                  {card.opponent.pool_record_label || card.opponent.de_record_label ? (
                    <p className="font-mono text-[11px] font-medium text-slate-500 whitespace-nowrap tabular-nums">
                      Pool {card.opponent.pool_record_label ?? "0-0"} · DE {card.opponent.de_record_label ?? "0-0"}
                    </p>
                  ) : null}
                </div>
              </div>

              {card.dossier ? (
                <p className="mt-3 text-sm leading-relaxed text-slate-700">
                  {cleanProseText(card.dossier.opponent_style_profile)}
                </p>
              ) : (
                <p className="mt-3 text-sm text-slate-500">
                  No scouting report synthesized yet. It will generate automatically once a bout against this opponent is analyzed.
                </p>
              )}
            </header>

            {card.dossier ? (
              <>
                {/* 2. Current Vulnerabilities & Rematch Game Plan */}
                <section className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Target className="w-4 h-4 text-sky-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900">
                      Current Vulnerabilities &amp; Rematch Game Plan
                    </h3>
                  </div>

                  <div className="space-y-2.5">
                    {card.dossier.rematch_game_plan.map((cue, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                          <span className="text-sm font-bold text-slate-900">
                            {idx + 1}. {cleanProseText(cue.cue_title)}
                          </span>
                          <span className="font-mono text-[11px] font-semibold bg-sky-100 text-sky-900 px-2 py-0.5 rounded">
                            {formatEnumLabel(cue.strip_zone)}
                          </span>
                        </div>
                        <p className="text-sm text-slate-700">{cleanProseText(cue.execution_detail)}</p>
                      </div>
                    ))}
                  </div>
                </section>

                {/* 3. What Worked Previously & Traps to Avoid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <section className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                      What Worked Previously
                    </h3>
                    <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                      {card.dossier.what_has_worked.map((item, idx) => (
                        <li key={idx}>{cleanProseText(item)}</li>
                      ))}
                    </ul>
                  </section>

                  <section className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-rose-900">
                      Traps &amp; Habits to Avoid
                    </h3>
                    <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                      {card.dossier.traps_to_avoid.map((item, idx) => (
                        <li key={idx}>{cleanProseText(item)}</li>
                      ))}
                    </ul>
                  </section>
                </div>

                {/* 4. How They Adjusted / Tendencies to Watch */}
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    How They Adjusted &amp; Tendencies to Watch
                  </h3>
                  <p className="text-sm leading-relaxed text-slate-700">
                    {cleanProseText(card.dossier.evolution_and_adjustments)}
                  </p>

                  {card.top_tendencies.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {card.top_tendencies.map((t) => (
                        <span
                          key={t.tag}
                          className="text-xs font-medium bg-slate-100 text-slate-800 px-2.5 py-1 rounded-lg"
                        >
                          {formatEnumLabel(t.tag)} ({t.count})
                        </span>
                      ))}
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}

            {/* Performance by Strip Zone vs. Opponent */}
            {card.strip_zones && card.strip_zones.some((z) => z.total > 0) ? (
              <StripZonePerformance
                zones={card.strip_zones}
                subtitle={
                  card.opponent.fencer_name
                    ? `Touches scored vs. received by strip zone (${card.opponent.fencer_name} vs. ${card.opponent.name})`
                    : `Touches scored vs. received by strip zone across logged bouts vs. ${card.opponent.name}`
                }
                variant="embedded"
              />
            ) : null}

            {/* Performance by Bout Phase vs. Opponent */}
            {card.phase_stats && card.phase_stats.some((p) => p.total > 0) ? (
              <PhasePerformance
                phases={card.phase_stats}
                subtitle={
                  card.opponent.fencer_name
                    ? `Touches scored vs. received by tactical phase (${card.opponent.fencer_name} vs. ${card.opponent.name})`
                    : `Touches scored vs. received by tactical phase vs. ${card.opponent.name}`
                }
                variant="embedded"
              />
            ) : null}

            {/* Momentum & Clutch Splits vs. Opponent (DE bouts only) */}
            {card.momentum_stats &&
            (card.momentum_stats.ahead.total +
              card.momentum_stats.tied.total +
              card.momentum_stats.trailing.total) > 0 ? (
              <MomentumClutchStats
                stats={card.momentum_stats}
                subtitle={
                  card.opponent.fencer_name
                    ? `DE bouts only — score-state, bounce-back, and period splits (${card.opponent.fencer_name} vs. ${card.opponent.name})`
                    : `DE bouts only — score-state, bounce-back, and period splits vs. ${card.opponent.name}`
                }
                variant="embedded"
              />
            ) : null}

            {/* 5. Underlying Bouts */}
            <section className="border-t border-slate-200 pt-4 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Underlying Logged Bouts ({card.bouts.length})
              </h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {card.bouts.map((bout) => (
                  <button
                    key={bout.id}
                    type="button"
                    onClick={() => onOpenBout(bout.id)}
                    className="w-full text-left px-4 py-3 bg-white hover:bg-slate-50 flex items-center justify-between gap-3 transition"
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {bout.tournament_event}
                      </p>
                      <p className="text-xs text-slate-500">
                        {bout.fencer_name} · <span className="font-mono">{bout.bout_date}</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-xs font-semibold text-slate-700">
                        {(bout.final_score ? bout.final_score.split(";")[0].trim() : "") ||
                          `${bout.touches_for}-${bout.touches_against}`}
                      </span>
                      {bout.outcome ? (
                        <span
                          className={`font-mono text-xs font-bold px-2 py-0.5 rounded ${
                            bout.outcome === "W"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {bout.outcome}
                        </span>
                      ) : null}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          </article>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="sticky top-14 z-20 -mx-4 sm:-mx-6 -mt-5 sm:-mt-6 px-4 sm:px-6 py-3 bg-[#131A2D]/95 backdrop-blur border-b border-white/10 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div
            role="radiogroup"
            aria-label="Filter by fencer"
            className="h-10 inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-1 gap-0.5 shrink-0"
          >
            {fencerFilterOptions.map((opt) => {
              const active =
                fencerFilterOptions.length === 1 || fencerFilter === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setFencerFilter(opt.value)}
                  className={`h-full px-3 sm:px-3.5 inline-flex items-center justify-center rounded-lg text-xs font-bold whitespace-nowrap transition ${
                    active
                      ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                      : "text-slate-200 hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label="Search opponent"
              aria-expanded={showSearch || Boolean(searchQuery)}
              onClick={() => {
                const next = !showSearch;
                setShowSearch(next);
                if (next) {
                  window.setTimeout(() => searchInputRef.current?.focus(), 0);
                }
              }}
              className={`h-10 inline-flex items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition ${
                showSearch || searchQuery
                  ? "border-pink-400/60 bg-white text-[#131A2D] ring-2 ring-pink-500/35"
                  : "border-white/15 bg-white/10 text-slate-100 hover:bg-white/15"
              }`}
            >
              <Search className="w-4 h-4" />
              <span className="hidden sm:inline">Search</span>
              {searchQuery && !showSearch ? (
                <span className="w-1.5 h-1.5 rounded-full bg-pink-500" />
              ) : null}
            </button>

            <div className="h-10 inline-flex items-center rounded-xl bg-white/10 border border-white/15 p-1 gap-0.5 shrink-0">
              {(
                [
                  { value: "", label: "All" },
                  { value: "Right", label: "RH" },
                  { value: "Left", label: "LH" },
                ] as const
              ).map((opt) => {
                const active = handednessFilter === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setHandednessFilter(opt.value)}
                    className={`h-full px-2.5 sm:px-3 inline-flex items-center justify-center rounded-lg text-xs font-bold transition ${
                      active
                        ? "bg-white text-[#131A2D] shadow-sm ring-2 ring-pink-500/45"
                        : "text-slate-200 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {showSearch || searchQuery ? (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label="Search opponent"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search opponent name..."
              className="w-full h-9 rounded-xl border border-white/20 bg-white pl-8 pr-8 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 shadow-xs focus:outline-none focus:ring-2 focus:ring-pink-400"
            />
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearchQuery("");
                setShowSearch(false);
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : null}
      </section>

      {!scoutingReportsLoaded ? (
        <div className="bg-white border border-strip-hairline rounded-2xl p-10 flex items-center justify-center text-sm text-slate-500 gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading scouting reports...
        </div>
      ) : filteredOpponents.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-sm text-slate-500">
          No scouting reports logged yet matching your filters.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredOpponents.map((opp) => {
            const cardKey = `${opp.id}-${opp.fencer_name || "all"}`;
            return (
              <div
                key={cardKey}
                onClick={() => onSelectOpponent(opp.id, opp.fencer_name || null)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectOpponent(opp.id, opp.fencer_name || null);
                  }
                }}
                className="text-left bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm hover:border-slate-400 transition space-y-2.5 cursor-pointer flex flex-col justify-between"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-base font-bold text-slate-900">
                          {parseOpponentName(opp.name).display}
                        </h3>
                        {opp.fencer_name ? (
                          <span className="text-[10px] font-semibold bg-sky-50 text-sky-800 border border-sky-200 px-1.5 py-0.5 rounded">
                            {formatFirstName(opp.fencer_name)}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-slate-500">
                        {opp.handedness}-Handed · {opp.bouts_count} bout(s)
                        {opp.last_bout_date ? ` · Last: ${opp.last_bout_date}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-col items-end shrink-0">
                      <span
                        className={`font-mono text-sm font-bold px-2.5 py-1 rounded-lg whitespace-nowrap ${getH2hPillClass(
                          opp.record_label
                        )}`}
                      >
                        H2H {opp.record_label}
                      </span>
                      {opp.pool_record_label || opp.de_record_label ? (
                        <span className="mt-1 font-mono text-[10px] font-medium text-slate-500 whitespace-nowrap tabular-nums">
                          Pool {opp.pool_record_label ?? "0-0"} · DE {opp.de_record_label ?? "0-0"}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {opp.style_preview ? (
                    <p className="text-sm text-slate-600 line-clamp-2">{opp.style_preview}</p>
                  ) : (
                    <p className="text-xs text-slate-400 italic">Scouting report pending first bout analysis.</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
