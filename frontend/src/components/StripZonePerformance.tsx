import {
  formatEnumLabel,
  STRIP_ZONES,
  type StripZone,
  type StripZoneStat,
  type TouchRecord,
} from "../types";

export function computeStripZoneStats(
  touches: Pick<TouchRecord, "strip_zone" | "result">[]
): StripZoneStat[] {
  const counts: Record<StripZone, { touches_for: number; touches_against: number }> = {
    own_warning_box: { touches_for: 0, touches_against: 0 },
    own_half: { touches_for: 0, touches_against: 0 },
    middle: { touches_for: 0, touches_against: 0 },
    opponent_half: { touches_for: 0, touches_against: 0 },
    opponent_warning_box: { touches_for: 0, touches_against: 0 },
  };

  for (const t of touches) {
    if (t.result === "no_touch") continue;
    const rawZone = t.strip_zone as string;
    const normalizedZone: StripZone =
      rawZone === "defending_half"
        ? "own_half"
        : rawZone === "attacking_half"
        ? "opponent_half"
        : t.strip_zone;
    const bucket = counts[normalizedZone];
    if (!bucket) continue;
    if (t.result === "touch_for") {
      bucket.touches_for += 1;
    } else {
      bucket.touches_against += 1;
    }
  }

  return STRIP_ZONES.map((z) => {
    const tf = counts[z.value].touches_for;
    const ta = counts[z.value].touches_against;
    const total = tf + ta;
    return {
      strip_zone: z.value,
      touches_for: tf,
      touches_against: ta,
      total,
      win_pct: total > 0 ? Math.round((tf / total) * 1000) / 10 : 0,
    };
  });
}

interface StripZonePerformanceProps {
  zones: StripZoneStat[];
  title?: string;
  subtitle?: string;
  variant?: "card" | "embedded";
}

export function StripZonePerformance({
  zones,
  title = "Performance by Strip Zone",
  subtitle = "Touches scored vs. received from your end line to your opponent's end line",
  variant = "card",
}: StripZonePerformanceProps) {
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

      {/* Horizontal Fencing Strip (Piste) Visual */}
      <div className="rounded-xl border border-slate-300 bg-slate-50 p-2 sm:p-3">
        <div className="grid grid-cols-5 divide-x divide-slate-300 rounded-lg overflow-hidden border border-slate-300 bg-white">
          {zones.map((zone) => {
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
                  <span className="sm:hidden">
                    {meta?.shortLabel ?? formatEnumLabel(zone.strip_zone)}
                  </span>
                  <span className="hidden sm:inline">
                    {meta?.label ?? formatEnumLabel(zone.strip_zone)}
                  </span>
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
  );
}
