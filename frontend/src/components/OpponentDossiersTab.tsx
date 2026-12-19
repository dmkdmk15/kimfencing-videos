import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  Mail,
  Search,
  Target,
} from "lucide-react";
import { getOpponentScoutingCard } from "../api";
import { formatEnumLabel, type OpponentScoutingCard, type OpponentSummary } from "../types";

interface OpponentDossiersTabProps {
  opponents: OpponentSummary[];
  userEmail: string;
  selectedOpponentId: number | null;
  onSelectOpponent: (opponentId: number | null) => void;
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

function formatScoutingCardForClipboard(card: OpponentScoutingCard): string {
  const { opponent, dossier, top_tendencies, bouts } = card;
  const lines: string[] = [
    `SCOUTING REPORT: ${opponent.name} (${opponent.handedness}-Handed Foil)`,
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

export function OpponentDossiersTab({
  opponents,
  userEmail,
  selectedOpponentId,
  onSelectOpponent,
  onOpenBout,
}: OpponentDossiersTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [handednessFilter, setHandednessFilter] = useState<"" | "Right" | "Left">("");
  const [card, setCard] = useState<OpponentScoutingCard | null>(null);
  const [loadingCard, setLoadingCard] = useState(false);
  const [copied, setCopied] = useState(false);

  const filteredOpponents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return opponents
      .filter((opp) => {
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
        return pa.firstMiddle.localeCompare(pb.firstMiddle, undefined, { sensitivity: "base" });
      });
  }, [opponents, searchQuery, handednessFilter]);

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
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`mailto:${encodeURIComponent(userEmail)}?subject=${encodeURIComponent(
                  `Scouting Report: ${card.opponent.name} (${card.opponent.handedness}-Handed Foil)`
                )}&body=${encodeURIComponent(formatScoutingCardForClipboard(card))}`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Mail className="w-3.5 h-3.5 text-slate-600" />
                Email Report
              </a>
              <button
                type="button"
                onClick={() => void handleCopyCard()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? "Copied!" : "Copy Report"}
              </button>
            </div>
          ) : null}
        </div>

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
      <section className="bg-white border border-strip-hairline rounded-2xl p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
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
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 shrink-0 self-start sm:self-auto">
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
                  className={`min-h-[34px] px-3.5 rounded-lg text-xs font-semibold transition ${
                    active
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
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
                  <h3 className="text-base font-bold text-slate-900">
                    {parseOpponentName(opp.name).display}
                  </h3>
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
                <p className="text-xs text-slate-400 italic">Scouting report pending first bout analysis.</p>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
