import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Loader2,
  RefreshCw,
  Search,
  UserCheck,
} from "lucide-react";
import { getBoutDetail, listBouts, patchTouch, resynthesizeBoutDossier } from "../api";
import {
  formatEnumLabel,
  HABIT_TAG_OPTIONS,
  type BoutDetail,
  type BoutSummary,
  type ErrorType,
  type Fencer,
  type HabitTag,
  type TouchRecord,
  type TouchResult,
} from "../types";

interface BoutLibraryTabProps {
  fencers: Fencer[];
  selectedBoutId: string | null;
  onSelectBout: (boutId: string | null) => void;
  onOpenOpponent: (opponentId: number) => void;
  onDataChanged: () => Promise<void>;
}

export function BoutLibraryTab({
  fencers,
  selectedBoutId,
  onSelectBout,
  onOpenOpponent,
  onDataChanged,
}: BoutLibraryTabProps) {
  const [filterFencer, setFilterFencer] = useState<string>("all");
  const [filterOpponent, setFilterOpponent] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [needsVerificationOnly, setNeedsVerificationOnly] = useState<boolean>(false);

  const [bouts, setBouts] = useState<BoutSummary[]>([]);
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [boutDetail, setBoutDetail] = useState<BoutDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [savingTouchId, setSavingTouchId] = useState<number | null>(null);
  const [editedSinceSync, setEditedSinceSync] = useState<boolean>(false);
  const [resynthesizing, setResynthesizing] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  async function fetchBouts() {
    setLoadingList(true);
    try {
      const rows = await listBouts({
        fencer: filterFencer,
        opponent: filterOpponent,
        date_from: dateFrom,
        date_to: dateTo,
        needs_verification: needsVerificationOnly,
      });
      setBouts(rows);
    } finally {
      setLoadingList(false);
    }
  }

  useEffect(() => {
    void fetchBouts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterFencer, filterOpponent, dateFrom, dateTo, needsVerificationOnly]);

  useEffect(() => {
    if (!selectedBoutId) {
      setBoutDetail(null);
      return;
    }
    let active = true;
    setLoadingDetail(true);
    setEditedSinceSync(false);
    setStatusMessage(null);
    getBoutDetail(selectedBoutId)
      .then((detail) => {
        if (active) setBoutDetail(detail);
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [selectedBoutId]);

  async function handleTouchUpdate(
    touch: TouchRecord,
    updates: Partial<
      Pick<TouchRecord, "result" | "habit_tag" | "error_type" | "action_summary" | "needs_verification">
    >
  ) {
    if (!boutDetail) return;
    setSavingTouchId(touch.id);
    try {
      const res = await patchTouch(boutDetail.id, touch.id, updates);
      setBoutDetail(res.bout);
      setEditedSinceSync(true);
      setStatusMessage("Touch saved. Click 'Re-synthesize Opponent Dossier' to update scouting card.");
      await fetchBouts();
      await onDataChanged();
    } finally {
      setSavingTouchId(null);
    }
  }

  async function handleResynthesize() {
    if (!boutDetail) return;
    setResynthesizing(true);
    setStatusMessage(null);
    try {
      await resynthesizeBoutDossier(boutDetail.id);
      setEditedSinceSync(false);
      setStatusMessage("Living Opponent Dossier re-synthesized with latest touch edits!");
      await onDataChanged();
    } finally {
      setResynthesizing(false);
    }
  }

  if (selectedBoutId) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onSelectBout(null)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="w-4 h-4" /> Back to Bout Library
          </button>

          {boutDetail ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenOpponent(boutDetail.opponent_id)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <UserCheck className="w-4 h-4 text-sky-700" />
                Open {boutDetail.opponent_name} Card
              </button>
              <button
                type="button"
                disabled={resynthesizing}
                onClick={() => void handleResynthesize()}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition ${
                  editedSinceSync
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-slate-900 hover:bg-slate-800"
                } disabled:opacity-60`}
              >
                {resynthesizing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                Re-synthesize Opponent Dossier
              </button>
            </div>
          ) : null}
        </div>

        {statusMessage ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900 flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        ) : null}

        {loadingDetail || !boutDetail ? (
          <div className="bg-white border border-strip-hairline rounded-2xl p-10 flex items-center justify-center text-slate-500 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" /> Loading bout report...
          </div>
        ) : (
          <>
            {/* Executive Summary Header */}
            <section className="bg-white border border-strip-hairline rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {boutDetail.tournament_event} · <span className="font-mono">{boutDetail.bout_date}</span>
                  </p>
                  <h2 className="text-xl font-bold tracking-tight text-slate-900 mt-1">
                    {boutDetail.fencer_name} vs. {boutDetail.opponent_name}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    {boutDetail.fencer_name} on {boutDetail.fencer_side} · Opponent {boutDetail.opponent_handedness}-handed
                    {boutDetail.visual_identifier ? ` · ID: ${boutDetail.visual_identifier}` : ""}
                  </p>
                </div>

                <div className="flex items-center gap-2.5">
                  {boutDetail.final_score ? (
                    <span className="font-mono text-lg font-bold bg-slate-100 text-slate-900 px-3 py-1.5 rounded-xl">
                      {boutDetail.final_score}
                    </span>
                  ) : null}
                  {boutDetail.outcome ? (
                    <span
                      className={`font-mono text-sm font-bold px-3 py-1.5 rounded-xl ${
                        boutDetail.outcome === "W"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-rose-100 text-rose-800"
                      }`}
                    >
                      {boutDetail.outcome === "W" ? "WIN" : "LOSS"} ({boutDetail.touches_for}-{boutDetail.touches_against})
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Executive Summary
                </h3>
                <p className="text-sm leading-relaxed text-slate-800">{boutDetail.bout_summary}</p>
              </div>

              {/* Tactical vs Execution & What Worked */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-800 mb-2">
                    What Worked (Scoring Engines)
                  </h3>
                  <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                    {boutDetail.what_worked.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
                    Opponent Mid-Bout Adjustments
                  </h3>
                  <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                    {boutDetail.opponent_adjustments.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-rose-800 mb-2">
                    Tactical Mistakes ({boutDetail.tactical_touch_errors} touch errors)
                  </h3>
                  <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                    {boutDetail.tactical_mistakes.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-800 mb-2">
                    Execution Errors ({boutDetail.execution_touch_errors} touch errors)
                  </h3>
                  <ul className="space-y-1.5 text-sm text-slate-800 list-disc pl-4">
                    {boutDetail.execution_errors.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>

            {/* Touch-by-Touch Editable Log */}
            <section className="bg-white border border-strip-hairline rounded-2xl p-5 sm:p-6 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Touch-by-Touch Log ({boutDetail.touches.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Edit result, habit tag, error type, action summary, or verification flag inline.
                  </p>
                </div>
                {boutDetail.verification_count > 0 ? (
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {boutDetail.verification_count} flagged for review
                  </span>
                ) : null}
              </div>

              <div className="space-y-3">
                {boutDetail.touches.map((touch) => (
                  <TouchEditorRow
                    key={touch.id}
                    touch={touch}
                    saving={savingTouchId === touch.id}
                    onSave={(updates) => handleTouchUpdate(touch, updates)}
                  />
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Filters */}
      <section className="bg-white border border-strip-hairline rounded-2xl p-4 sm:p-5 shadow-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label htmlFor="lib-fencer" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Fencer
            </label>
            <select
              id="lib-fencer"
              value={filterFencer}
              onChange={(e) => setFilterFencer(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="all">All Fencers</option>
              {fencers.map((f) => (
                <option key={f.id} value={f.name}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="lib-opp" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Opponent
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                id="lib-opp"
                type="text"
                value={filterOpponent}
                onChange={(e) => setFilterOpponent(e.target.value)}
                placeholder="Search opponent..."
                className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm"
              />
            </div>
          </div>

          <div>
            <label htmlFor="lib-from" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              From Date
            </label>
            <input
              id="lib-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-mono"
            />
          </div>

          <div>
            <label htmlFor="lib-to" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              To Date
            </label>
            <input
              id="lib-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-mono"
            />
          </div>

          <div className="flex items-end">
            <label className="w-full min-h-[40px] flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={needsVerificationOnly}
                onChange={(e) => setNeedsVerificationOnly(e.target.checked)}
                className="rounded border-slate-300 text-amber-600 focus:ring-amber-600"
              />
              Needs Verification Only
            </label>
          </div>
        </div>
      </section>

      {/* Bouts List */}
      {loadingList ? (
        <div className="bg-white border border-strip-hairline rounded-2xl p-10 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading bout library...
        </div>
      ) : bouts.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-sm text-slate-500">
          No analyzed bouts match the selected filters yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {bouts.map((bout) => (
            <button
              key={bout.id}
              type="button"
              onClick={() => onSelectBout(bout.id)}
              className="text-left bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm hover:border-slate-400 transition space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {bout.tournament_event} · <span className="font-mono">{bout.bout_date}</span>
                  </p>
                  <h3 className="text-base font-bold text-slate-900 mt-0.5">
                    {bout.fencer_name} vs. {bout.opponent_name}
                  </h3>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {bout.final_score ? (
                    <span className="font-mono text-xs font-bold bg-slate-100 px-2.5 py-1 rounded-lg text-slate-900">
                      {bout.final_score}
                    </span>
                  ) : null}
                  {bout.outcome ? (
                    <span
                      className={`font-mono text-xs font-bold px-2 py-1 rounded-lg ${
                        bout.outcome === "W"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-rose-100 text-rose-800"
                      }`}
                    >
                      {bout.outcome}
                    </span>
                  ) : null}
                </div>
              </div>

              <p className="text-sm text-slate-600 line-clamp-2">{bout.bout_summary}</p>

              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="font-mono bg-slate-100 text-slate-700 px-2 py-0.5 rounded">
                  {bout.touches_for}F / {bout.touches_against}A
                </span>
                <span className="bg-rose-50 text-rose-800 px-2 py-0.5 rounded">
                  Tactical: {bout.tactical_touch_errors}
                </span>
                <span className="bg-amber-50 text-amber-800 px-2 py-0.5 rounded">
                  Execution: {bout.execution_touch_errors}
                </span>
                {bout.verification_count > 0 ? (
                  <span className="ml-auto inline-flex items-center gap-1 bg-amber-100 text-amber-900 font-semibold px-2 py-0.5 rounded">
                    <AlertTriangle className="w-3 h-3" /> {bout.verification_count} verify
                  </span>
                ) : null}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface TouchEditorRowProps {
  touch: TouchRecord;
  saving: boolean;
  onSave: (
    updates: Partial<
      Pick<TouchRecord, "result" | "habit_tag" | "error_type" | "action_summary" | "needs_verification">
    >
  ) => Promise<void>;
}

function TouchEditorRow({ touch, saving, onSave }: TouchEditorRowProps) {
  const [summaryDraft, setSummaryDraft] = useState(touch.action_summary);

  useEffect(() => {
    setSummaryDraft(touch.action_summary);
  }, [touch.action_summary]);

  const isFor = touch.result === "touch_for";

  return (
    <div
      className={`rounded-xl border p-3.5 transition ${
        touch.needs_verification
          ? "border-amber-300 bg-amber-50/40"
          : isFor
          ? "border-emerald-200 bg-emerald-50/20"
          : "border-rose-200 bg-rose-50/20"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-bold bg-slate-900 text-white px-2 py-0.5 rounded">
            P{touch.period} · {touch.timestamp}
          </span>
          {touch.score_before ? (
            <span className="font-mono text-xs text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded">
              Before {touch.score_before}
            </span>
          ) : null}
          <span className="text-xs font-medium text-slate-700 bg-white border border-slate-200 px-2 py-0.5 rounded">
            {formatEnumLabel(touch.strip_zone)}
          </span>
          <span className="text-xs text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded">
            {formatEnumLabel(touch.phase)}
          </span>
          {touch.opp_tendency ? (
            <span className="font-mono text-[11px] bg-sky-50 text-sky-800 border border-sky-200 px-2 py-0.5 rounded">
              opp:{touch.opp_tendency}
            </span>
          ) : null}
        </div>

        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 cursor-pointer">
          <input
            type="checkbox"
            checked={touch.needs_verification}
            disabled={saving}
            onChange={(e) => void onSave({ needs_verification: e.target.checked })}
            className="rounded border-amber-400 text-amber-600 focus:ring-amber-600"
          />
          Needs verification
        </label>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-start">
        <div className="md:col-span-2">
          <select
            aria-label="Touch Result"
            value={touch.result}
            disabled={saving}
            onChange={(e) => void onSave({ result: e.target.value as TouchResult })}
            className={`w-full min-h-[38px] rounded-lg border px-2.5 text-xs font-bold ${
              isFor
                ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                : "border-rose-300 bg-rose-50 text-rose-900"
            }`}
          >
            <option value="touch_for">Touch For (Green)</option>
            <option value="touch_against">Touch Against (Red)</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <select
            aria-label="Error Type"
            value={touch.error_type}
            disabled={saving}
            onChange={(e) => void onSave({ error_type: e.target.value as ErrorType })}
            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
          >
            <option value="none">Error: None</option>
            <option value="tactical">Tactical Error</option>
            <option value="execution">Execution Error</option>
            <option value="both">Both (Tac + Exec)</option>
          </select>
        </div>

        <div className="md:col-span-3">
          <select
            aria-label="Habit Tag"
            value={touch.habit_tag}
            disabled={saving}
            onChange={(e) => void onSave({ habit_tag: e.target.value as HabitTag })}
            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
          >
            {HABIT_TAG_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-5 flex gap-1.5">
          <input
            type="text"
            value={summaryDraft}
            disabled={saving}
            onChange={(e) => setSummaryDraft(e.target.value)}
            onBlur={() => {
              if (summaryDraft.trim() && summaryDraft.trim() !== touch.action_summary) {
                void onSave({ action_summary: summaryDraft.trim() });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
            className="flex-1 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800"
          />
          {saving ? <Loader2 className="w-4 h-4 animate-spin text-slate-400 self-center shrink-0" /> : null}
        </div>
      </div>
    </div>
  );
}
