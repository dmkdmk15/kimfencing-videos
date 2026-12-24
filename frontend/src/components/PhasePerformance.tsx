import {
  BOUT_PHASES,
  formatEnumLabel,
  type BoutPhase,
  type PhaseStat,
  type TouchRecord,
} from "../types";

export function computePhaseStats(
  touches: Pick<TouchRecord, "phase" | "result">[]
): PhaseStat[] {
  const counts: Record<BoutPhase, { touches_for: number; touches_against: number }> = {
    off_the_line: { touches_for: 0, touches_against: 0 },
    own_march: { touches_for: 0, touches_against: 0 },
    defense_vs_march: { touches_for: 0, touches_against: 0 },
    pull_short_takeover: { touches_for: 0, touches_against: 0 },
    counterattack_aip: { touches_for: 0, touches_against: 0 },
    close_quarters: { touches_for: 0, touches_against: 0 },
  };

  for (const t of touches) {
    if (t.result === "no_touch") continue;
    const bucket = counts[t.phase];
    if (!bucket) continue;
    if (t.result === "touch_for") {
      bucket.touches_for += 1;
    } else {
      bucket.touches_against += 1;
    }
  }

  return BOUT_PHASES.map((p) => {
    const tf = counts[p.value].touches_for;
    const ta = counts[p.value].touches_against;
    const total = tf + ta;
    return {
      phase: p.value,
      touches_for: tf,
      touches_against: ta,
      total,
      win_pct: total > 0 ? Math.round((tf / total) * 1000) / 10 : 0,
    };
  });
}

interface PhasePerformanceProps {
  phases: PhaseStat[];
  title?: string;
  subtitle?: string;
  variant?: "card" | "embedded";
}

export function PhasePerformance({
  phases,
  title = "Performance by Bout Phase",
  subtitle = "Touches scored vs. received by tactical phase",
  variant = "card",
}: PhasePerformanceProps) {
  const containerClass =
    variant === "card"
      ? "bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm space-y-4"
      : "rounded-xl border border-slate-200 bg-white p-4 space-y-3";

  const headingClass =
    variant === "card"
      ? "text-base font-bold text-slate-900"
      : "text-xs font-bold uppercase tracking-wider text-slate-700";

  return (
    <section className={containerClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className={headingClass}>{title}</h3>
          <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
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

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        {phases.map((item) => {
          const forPct = item.total > 0 ? (item.touches_for / item.total) * 100 : 0;
          const againstPct = item.total > 0 ? (item.touches_against / item.total) * 100 : 0;
          const tintClass =
            item.total === 0
              ? "border-slate-200 bg-slate-50/70"
              : item.win_pct >= 55
              ? "border-emerald-200 bg-emerald-50/40"
              : item.win_pct <= 45
              ? "border-rose-200 bg-rose-50/40"
              : "border-slate-200 bg-slate-50/50";

          const meta = BOUT_PHASES.find((p) => p.value === item.phase);

          return (
            <div
              key={item.phase}
              className={`rounded-xl border px-3 py-2.5 flex flex-col justify-between gap-1.5 ${tintClass}`}
            >
              <div>
                <p className="text-xs font-bold text-slate-800 leading-tight">
                  {meta?.label ?? formatEnumLabel(item.phase)}
                </p>
                {meta?.description ? (
                  <p className="text-[10px] text-slate-500 mt-0.5 leading-tight">
                    {meta.description}
                  </p>
                ) : null}
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
                  {item.total > 0 ? `${item.win_pct}%` : "—"}
                </span>
                <span className="font-mono text-xs text-slate-600 tabular-nums">
                  {item.touches_for}–{item.touches_against}
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 overflow-hidden flex">
                <div className="bg-emerald-600 h-full" style={{ width: `${forPct}%` }} />
                <div className="bg-rose-600 h-full" style={{ width: `${againstPct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
