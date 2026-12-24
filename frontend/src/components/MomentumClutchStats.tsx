import type {
  DePeriodStat,
  MomentumStats,
  ScoreBucketStat,
  TouchRecord,
} from "../types";

const SCORE_PAIR_RE = /(\d{1,2})\s*[-–:]\s*(\d{1,2})/;

function finalizeBucket(tf: number, ta: number): ScoreBucketStat {
  const total = tf + ta;
  return {
    touches_for: tf,
    touches_against: ta,
    total,
    win_pct: total > 0 ? Math.round((tf / total) * 1000) / 10 : 0,
  };
}

export function computeMomentumStats(
  touches: Pick<TouchRecord, "touch_order" | "period" | "score_before" | "result">[],
  isPoolBout: boolean
): MomentumStats {
  const ordered = isPoolBout
    ? []
    : [...touches].sort((a, b) => a.touch_order - b.touch_order);
  const b = {
    opening: [0, 0],
    ahead: [0, 0],
    tied: [0, 0],
    trailing: [0, 0],
    clutch: [0, 0],
    bounce1: [0, 0],
    bounce2: [0, 0],
  };
  const dePeriods: Record<number, [number, number]> = {
    1: [0, 0],
    2: [0, 0],
    3: [0, 0],
    4: [0, 0],
  };

  let runFor = 0;
  let runAgainst = 0;
  let consecAgainst = 0;

  for (const t of ordered) {
    if (t.result === "no_touch") continue;
    const idx = t.result === "touch_for" ? 0 : 1;
    const period = t.period || 1;
    const match = t.score_before ? SCORE_PAIR_RE.exec(t.score_before) : null;
    const sFor = match ? Number(match[1]) : runFor;
    const sAgainst = match ? Number(match[2]) : runAgainst;

    if (sFor === 0 && sAgainst === 0) b.opening[idx] += 1;
    if (sFor > sAgainst) b.ahead[idx] += 1;
    else if (sFor < sAgainst) b.trailing[idx] += 1;
    else b.tied[idx] += 1;

    const isClutch = isPoolBout
      ? sFor >= 4 || sAgainst >= 4
      : sFor >= 12 || sAgainst >= 12 || period >= 4;
    if (isClutch) b.clutch[idx] += 1;

    if (consecAgainst >= 1) b.bounce1[idx] += 1;
    if (consecAgainst >= 2) b.bounce2[idx] += 1;

    if (!isPoolBout) {
      const pKey = period >= 4 ? 4 : Math.max(1, Math.min(3, period));
      dePeriods[pKey][idx] += 1;
    }

    if (t.result === "touch_for") {
      runFor = sFor + 1;
      runAgainst = sAgainst;
      consecAgainst = 0;
    } else {
      runFor = sFor;
      runAgainst = sAgainst + 1;
      consecAgainst += 1;
    }
  }

  const periodLabels: Record<number, string> = { 1: "P1", 2: "P2", 3: "P3", 4: "PRIO" };
  const de_periods: DePeriodStat[] = [];
  const hasDeTouches = !isPoolBout && ordered.length > 0;
  if (hasDeTouches) {
    for (const pNum of [1, 2, 3, 4]) {
      const fin = finalizeBucket(dePeriods[pNum][0], dePeriods[pNum][1]);
      if (pNum === 4 && fin.total === 0) continue;
      de_periods.push({
        period: pNum,
        label: periodLabels[pNum],
        ...fin,
      });
    }
  }

  return {
    opening_touch: finalizeBucket(b.opening[0], b.opening[1]),
    ahead: finalizeBucket(b.ahead[0], b.ahead[1]),
    tied: finalizeBucket(b.tied[0], b.tied[1]),
    trailing: finalizeBucket(b.trailing[0], b.trailing[1]),
    clutch: finalizeBucket(b.clutch[0], b.clutch[1]),
    bounce_back_1: finalizeBucket(b.bounce1[0], b.bounce1[1]),
    bounce_back_2_plus: finalizeBucket(b.bounce2[0], b.bounce2[1]),
    de_periods,
  };
}

function StatTile({
  label,
  hint,
  stat,
}: {
  label: string;
  hint?: string;
  stat: ScoreBucketStat;
}) {
  const forPct = stat.total > 0 ? (stat.touches_for / stat.total) * 100 : 0;
  const againstPct = stat.total > 0 ? (stat.touches_against / stat.total) * 100 : 0;
  const tintClass =
    stat.total === 0
      ? "border-slate-200 bg-slate-50/70"
      : stat.win_pct >= 55
      ? "border-emerald-200 bg-emerald-50/40"
      : stat.win_pct <= 45
      ? "border-rose-200 bg-rose-50/40"
      : "border-slate-200 bg-slate-50/50";

  return (
    <div className={`rounded-xl border px-3 py-2.5 flex flex-col justify-between gap-1.5 ${tintClass}`}>
      <div>
        <p className="text-xs font-bold text-slate-800 leading-tight">{label}</p>
        {hint ? <p className="text-[10px] text-slate-500 mt-0.5 leading-tight">{hint}</p> : null}
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
          {stat.total > 0 ? `${stat.win_pct}%` : "—"}
        </span>
        <span className="font-mono text-xs text-slate-600 tabular-nums">
          {stat.touches_for}–{stat.touches_against}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden flex">
        <div className="bg-emerald-600 h-full" style={{ width: `${forPct}%` }} />
        <div className="bg-rose-600 h-full" style={{ width: `${againstPct}%` }} />
      </div>
    </div>
  );
}

interface MomentumClutchStatsProps {
  stats: MomentumStats;
  title?: string;
  subtitle?: string;
  variant?: "card" | "embedded";
}

export function MomentumClutchStats({
  stats,
  title = "Momentum & Clutch Splits",
  subtitle = "DE bouts only — bounce-back composure, score-state performance, and period splits",
  variant = "card",
}: MomentumClutchStatsProps) {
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
      <div>
        <h3 className={headingClass}>{title}</h3>
        <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
      </div>

      {/* Score-State Splits */}
      <div className="space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Score State &amp; Clutch
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <StatTile label="Ahead" stat={stats.ahead} />
          <StatTile label="Tied" stat={stats.tied} />
          <StatTile label="Trailing" stat={stats.trailing} />
          <StatTile label="Clutch" hint="12+ DE · PRIO" stat={stats.clutch} />
        </div>
      </div>

      {/* Bounce-Back & Opening Touch */}
      <div className="space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Momentum &amp; Reset
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <StatTile
            label="Bounce-Back (After 1 Against)"
            hint="Next touch after conceding"
            stat={stats.bounce_back_1}
          />
          <StatTile
            label="Stop the Run (After 2+ Against)"
            hint="After conceding 2+ in a row"
            stat={stats.bounce_back_2_plus}
          />
          <StatTile
            label="Opening Touch (0–0)"
            hint="First point of the bout"
            stat={stats.opening_touch}
          />
        </div>
      </div>

      {/* DE Period Splits (only when DE bouts are present) */}
      {stats.de_periods.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            DE Period Splits
          </p>
          <div
            className={`grid gap-2.5 ${
              stats.de_periods.length === 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"
            }`}
          >
            {stats.de_periods.map((p) => (
              <StatTile key={p.period} label={p.label} stat={p} />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
