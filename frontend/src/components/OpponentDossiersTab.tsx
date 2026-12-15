import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  RefreshCw,
  Search,
  Target,
} from "lucide-react";
import { getOpponentScoutingCard, resynthesizeOpponentDossier } from "../api";
import type { OpponentScoutingCard, OpponentSummary } from "../types";

interface OpponentDossiersTabProps {
  opponents: OpponentSummary[];
  selectedOpponentId: number | null;
  onSelectOpponent: (opponentId: number | null) => void;
  onOpenBout: (boutId: string) => void;
  onRefreshOpponents: () => Promise<void>;
}

function formatScoutingCardForClipboard(card: OpponentScoutingCard): string {
  const { opponent, dossier, top_tendencies, bouts } = card;
  const lines: string[] = [
    `SCOUTING CARD: ${opponent.name} (${opponent.handedness}-Handed Foil)`,
    `H2H Record: ${opponent.record_label} across ${opponent.bouts_count} bout(s)`,
    "",
  ];
  if (dossier) {
    lines.push("PROFILE:");
    lines.push(dossier.opponent_style_profile);
    lines.push("");
    lines.push("REMATCH GAME PLAN (CUES):");
    dossier.rematch_game_plan.forEach((cue, i) => {
      lines.push(`${i + 1}. [${cue.strip_zone}] ${cue.cue_title} — ${cue.execution_detail}`);
    });
    lines.push("");
    lines.push("WHAT WORKED PREVIOUSLY:");
    dossier.what_has_worked.forEach((w) => lines.push(`- ${w}`));
    lines.push("");
    lines.push("HOW THEY ADJUSTED:");
    lines.push(dossier.evolution_and_adjustments);
    lines.push("");
    lines.push("TRAPS TO AVOID:");
    dossier.traps_to_avoid.forEach((t) => lines.push(`- ${t}`));
  }
  if (top_tendencies.length > 0) {
    lines.push("");
    lines.push(
      `TOP TENDENCIES: ${top_tendencies.map((t) => `${t.tag} (${t.count})`).join(", ")}`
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

export function OpponentDossiersTab({
  opponents,
  selectedOpponentId,
  onSelectOpponent,
  onOpenBout,
  onRefreshOpponents,
}: OpponentDossiersTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [handFilter, setHandFilter] = useState<"ALL" | "Right" | "Left">("ALL");
  const [card, setCard] = useState<OpponentScoutingCard | null>(null);
  const [loadingCard, setLoadingCard] = useState(false);
  const [copied, setCopied] = useState(false);
  const [resynthesizing, setResynthesizing] = useState(false);

  const filteredOpponents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return opponents.filter((opp) => {
      if (handFilter !== "ALL" && opp.handedness !== handFilter) return false;
      if (q && !opp.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [opponents, searchQuery, handFilter]);

  useEffect(() => {
    if (!selectedOpponentId) {
      setCard(null);
      return;
    }
    let active = true;
    setLoadingCard(true);
    setCopied(false);
    getOpponentScoutingCard(selectedOpponentId)
      .then((res) => {
        if (active) setCard(res);
      })
      .finally(() => {
        if (active) setLoadingCard(false);
      });
    return () => {
      active = false;
    };
  }, [selectedOpponentId]);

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

  async function handleResynthesize() {
    if (!card) return;
    setResynthesizing(true);
    try {
      const updated = await resynthesizeOpponentDossier(card.opponent.id);
      setCard(updated);
      await onRefreshOpponents();
    } finally {
      setResynthesizing(false);
    }
  }

  if (selectedOpponentId) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectOpponent(null)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="w-4 h-4" /> Opponent Directory
          </button>

          {card ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={resynthesizing || card.bouts.length === 0}
                onClick={() => void handleResynthesize()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                {resynthesizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                Refresh Card
              </button>
              <button
                type="button"
                onClick={() => void handleCopyCard()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? "Copied!" : "Copy Scouting Card"}
              </button>
            </div>
          ) : null}
        </div>

        {loadingCard || !card ? (
          <div className="bg-white border border-strip-hairline rounded-2xl p-12 flex items-center justify-center text-slate-500 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" /> Loading 1-page scouting card...
          </div>
        ) : (
          <article className="bg-white border border-strip-hairline rounded-2xl p-5 sm:p-7 shadow-sm space-y-6 max-w-3xl mx-auto">
            {/* 1. Profile Header */}
            <header className="border-b border-slate-200 pb-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider bg-slate-900 text-white px-2 py-0.5 rounded">
                      {card.opponent.handedness}-Handed Foil
                    </span>
                    <span className="font-mono text-xs font-semibold text-slate-600">
                      {card.opponent.bouts_count} bout(s) logged
                    </span>
                  </div>
                  <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 mt-1.5">
                    {card.opponent.name}
                  </h2>
                </div>

                <div className="text-right">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Head-to-Head
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {card.opponent.record_label}
                  </p>
                </div>
              </div>

              {card.dossier ? (
                <p className="mt-3 text-sm leading-relaxed text-slate-700">
                  {card.dossier.opponent_style_profile}
                </p>
              ) : (
                <p className="mt-3 text-sm text-slate-500">
                  No dossier synthesized yet. Click &ldquo;Refresh Card&rdquo; once a bout is logged.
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
                            {idx + 1}. {cue.cue_title}
                          </span>
                          <span className="font-mono text-[11px] font-semibold bg-sky-100 text-sky-900 px-2 py-0.5 rounded">
                            {cue.strip_zone}
                          </span>
                        </div>
                        <p className="text-sm text-slate-700">{cue.execution_detail}</p>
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
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </section>

                  <section className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-rose-900">
                      Traps &amp; Habits to Avoid
                    </h3>
                    <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                      {card.dossier.traps_to_avoid.map((item, idx) => (
                        <li key={idx}>{item}</li>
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
                    {card.dossier.evolution_and_adjustments}
                  </p>

                  {card.top_tendencies.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {card.top_tendencies.map((t) => (
                        <span
                          key={t.tag}
                          className="font-mono text-xs bg-slate-100 text-slate-800 px-2.5 py-1 rounded-lg"
                        >
                          {t.tag} ({t.count})
                        </span>
                      ))}
                    </div>
                  ) : null}
                </section>
              </>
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
                        {bout.final_score || `${bout.touches_for}-${bout.touches_against}`}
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
      <section className="bg-white border border-strip-hairline rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search opponent directory by name..."
            className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 text-sm"
          />
        </div>
        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl shrink-0">
          {(["ALL", "Right", "Left"] as const).map((hand) => (
            <button
              key={hand}
              type="button"
              onClick={() => setHandFilter(hand)}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition ${
                handFilter === hand ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              {hand === "ALL" ? "All Hands" : `${hand}-Hand`}
            </button>
          ))}
        </div>
      </section>

      {filteredOpponents.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-sm text-slate-500">
          No opponents logged yet matching your search.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredOpponents.map((opp) => (
            <button
              key={opp.id}
              type="button"
              onClick={() => onSelectOpponent(opp.id)}
              className="text-left bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm hover:border-slate-400 transition space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">{opp.name}</h3>
                  <p className="text-xs text-slate-500">
                    {opp.handedness}-Handed · {opp.bouts_count} bout(s)
                    {opp.last_bout_date ? ` · Last: ${opp.last_bout_date}` : ""}
                  </p>
                </div>
                <span className="font-mono text-sm font-bold bg-slate-100 text-slate-900 px-2.5 py-1 rounded-lg">
                  H2H {opp.record_label}
                </span>
              </div>
              {opp.style_preview ? (
                <p className="text-sm text-slate-600 line-clamp-2">{opp.style_preview}</p>
              ) : (
                <p className="text-xs text-slate-400 italic">Scouting card pending first bout analysis.</p>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
