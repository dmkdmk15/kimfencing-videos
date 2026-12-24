import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Mail,
  Pencil,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  Video,
  X,
} from "lucide-react";
import {
  deleteBout,
  emailBoutReport,
  getBoutDetail,
  listBouts,
  patchBoutMetadata,
  patchTouch,
  resynthesizeBoutDossier,
} from "../api";
import { MomentumClutchStats, computeMomentumStats } from "./MomentumClutchStats";
import { PhasePerformance, computePhaseStats } from "./PhasePerformance";
import { ScoreProgressionChart } from "./ScoreProgressionChart";
import { computeStripZoneStats, StripZonePerformance } from "./StripZonePerformance";
import { validateCombinedScoreString } from "../scoreValidation";
import {
  ACTION_TYPE_OPTIONS,
  BOUT_PHASES,
  buildFencerOptions,
  buildGooglePhotosSearchUrl,
  HABIT_TAG_OPTIONS,
  parseOpponentName,
  parseTimestampToSeconds,
  sortOpponentsByLastName,
  STRIP_ZONES,
  TARGET_LINE_OPTIONS,
  type ActionType,
  type BoutDetail,
  type BoutPhase,
  type BoutSummary,
  type ErrorType,
  type Fencer,
  type HabitTag,
  type OpponentSummary,
  type StripZone,
  type TargetLine,
  type TouchRecord,
  type TouchResult,
} from "../types";

const EVENT_TYPES = ["Y10", "Y12", "Y14", "CDT", "JNR", "SNR"] as const;
const ROUNDS = [
  "Pool",
  "T256",
  "T128",
  "T64",
  "T32",
  "T16",
  "T8",
  "T4",
  "Final",
] as const;

function parseTournamentEvent(raw: string): {
  tournamentName: string;
  eventType: string;
  round: string;
} {
  const parts = raw.split("·").map((p) => p.trim()).filter(Boolean);
  let eventType = "";
  let round = "";
  const remaining: string[] = [];
  for (const part of parts) {
    if (!eventType && (EVENT_TYPES as readonly string[]).includes(part.toUpperCase())) {
      eventType = part.toUpperCase();
    } else if (!round && part.toLowerCase() === "pools") {
      round = "Pool";
    } else if (!round && (ROUNDS as readonly string[]).some((r) => r.toLowerCase() === part.toLowerCase())) {
      round = (ROUNDS as readonly string[]).find((r) => r.toLowerCase() === part.toLowerCase()) || part;
    } else {
      remaining.push(part);
    }
  }
  return {
    tournamentName: remaining.join(" · ") || raw.trim(),
    eventType: eventType || "Y14",
    round: round || "Pool",
  };
}

function splitFinalScore(raw?: string | null): { mainScore: string; periodScores: string } {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return { mainScore: "", periodScores: "" };
  const idx = cleaned.indexOf(";");
  if (idx === -1) return { mainScore: cleaned, periodScores: "" };
  const mainScore = cleaned.slice(0, idx).trim();
  const periodScores = cleaned
    .slice(idx + 1)
    .trim()
    .replace(/\s*,\s*/g, " · ");
  return { mainScore, periodScores };
}

interface BoutLibraryTabProps {
  fencers: Fencer[];
  opponents: OpponentSummary[];
  userEmail: string;
  selectedBoutId: string | null;
  onSelectBout: (boutId: string | null) => void;
  onOpenOpponent: (opponentId: number, fencerName?: string) => void;
  onDataChanged: () => Promise<void>;
}

function isPoolEvent(tournamentEvent: string): boolean {
  return /\bpools?\b/i.test(tournamentEvent);
}

export function BoutLibraryTab({
  fencers,
  opponents,
  selectedBoutId,
  onSelectBout,
  onOpenOpponent,
  onDataChanged,
}: BoutLibraryTabProps) {
  const fencerFilterOptions = useMemo(() => {
    const base = buildFencerOptions(fencers);
    if (base.length <= 1) return base;
    return [
      ...base,
      { value: "all", label: base.length === 2 ? "Both" : "All" },
    ];
  }, [fencers]);

  const [filterFencer, setFilterFencer] = useState<string>(() => {
    try {
      const saved = window.sessionStorage.getItem("kf_fencer_library");
      if (saved && (saved === "all" || fencerFilterOptions.some((o) => o.value === saved))) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return "all";
  });

  useEffect(() => {
    if (
      filterFencer !== "all" &&
      fencerFilterOptions.length > 0 &&
      !fencerFilterOptions.some((o) => o.value === filterFencer)
    ) {
      setFilterFencer("all");
    }
  }, [fencerFilterOptions, filterFencer]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem("kf_fencer_library", filterFencer);
    } catch {
      // ignore storage errors
    }
  }, [filterFencer]);
  const [filterOpponent, setFilterOpponent] = useState<string>("");
  const [showSearch, setShowSearch] = useState<boolean>(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [roundFilter, setRoundFilter] = useState<"all" | "pools" | "de">("all");
  const [tournamentQuery, setTournamentQuery] = useState<string>("");
  const [needsVerificationOnly, setNeedsVerificationOnly] = useState<boolean>(false);

  const [bouts, setBouts] = useState<BoutSummary[]>([]);
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [boutDetail, setBoutDetail] = useState<BoutDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [savingTouchId, setSavingTouchId] = useState<number | null>(null);
  const [deletingBoutId, setDeletingBoutId] = useState<string | null>(null);
  const [editedSinceSync, setEditedSinceSync] = useState<boolean>(false);
  const [resynthesizing, setResynthesizing] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showTouchLog, setShowTouchLog] = useState<boolean>(false);
  const [activeVideoClip, setActiveVideoClip] = useState<number>(1);
  const [showVideoPlayer, setShowVideoPlayer] = useState<boolean>(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoSectionRef = useRef<HTMLDivElement | null>(null);
  const pendingSeekRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveVideoClip(1);
    pendingSeekRef.current = null;
  }, [selectedBoutId]);

  function handleJumpToTouch(touch: TouchRecord) {
    const clipCount = boutDetail?.video_clip_count ?? 0;
    if (clipCount <= 0) return;
    const targetClip = Math.min(Math.max(1, touch.period || 1), clipCount);
    const targetSeconds = Math.max(0, parseTimestampToSeconds(touch.timestamp) - 3);
    setShowVideoPlayer(true);

    if (targetClip !== activeVideoClip) {
      pendingSeekRef.current = targetSeconds;
      setActiveVideoClip(targetClip);
    } else if (videoRef.current) {
      videoRef.current.currentTime = targetSeconds;
      void videoRef.current.play().catch(() => {});
    } else {
      pendingSeekRef.current = targetSeconds;
    }

    videoSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // Inline metadata editing state
  const [editingMeta, setEditingMeta] = useState<boolean>(false);
  const [savingMeta, setSavingMeta] = useState<boolean>(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [editFencer, setEditFencer] = useState<string>("");
  const [editOpponent, setEditOpponent] = useState<string>("");
  const [editOppHand, setEditOppHand] = useState<"Right" | "Left">("Right");
  const [editSide, setEditSide] = useState<"Auto" | "Left" | "Right">("Auto");
  const [editTournamentName, setEditTournamentName] = useState<string>("");
  const [editEventType, setEditEventType] = useState<string>("Y14");
  const [editRound, setEditRound] = useState<string>("Pool");
  const [editDate, setEditDate] = useState<string>("");
  const [editScore, setEditScore] = useState<string>("");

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

  const filteredBouts = useMemo(() => {
    const tQuery = tournamentQuery.trim().toLowerCase();
    return bouts.filter((b) => {
      if (roundFilter === "pools" && !isPoolEvent(b.tournament_event)) return false;
      if (roundFilter === "de" && isPoolEvent(b.tournament_event)) return false;
      if (tQuery && !b.tournament_event.toLowerCase().includes(tQuery)) return false;
      return true;
    });
  }, [bouts, roundFilter, tournamentQuery]);

  const activeAdvancedCount =
    (dateFrom ? 1 : 0) +
    (dateTo ? 1 : 0) +
    (roundFilter !== "all" ? 1 : 0) +
    (tournamentQuery.trim() ? 1 : 0) +
    (needsVerificationOnly ? 1 : 0);

  useEffect(() => {
    if (!selectedBoutId) {
      setBoutDetail(null);
      return;
    }
    let active = true;
    setLoadingDetail(true);
    setEditedSinceSync(false);
    setStatusMessage(null);
    setShowTouchLog(false);
    setEditingMeta(false);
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

  function openEditMetadata(bout: BoutDetail) {
    const parsed = parseTournamentEvent(bout.tournament_event);
    setEditFencer(bout.fencer_name);
    setEditOpponent(bout.opponent_name);
    setEditOppHand(bout.opponent_handedness);
    setEditSide(
      bout.fencer_side === "Left" || bout.fencer_side === "Right"
        ? bout.fencer_side
        : "Auto"
    );
    setEditTournamentName(parsed.tournamentName);
    setEditEventType(parsed.eventType);
    setEditRound(parsed.round);
    setEditDate(bout.bout_date);
    setEditScore(bout.final_score ?? "");
    setMetaError(null);
    setEditingMeta(true);
  }

  const editScoreError = useMemo(
    () => (editingMeta ? validateCombinedScoreString(editScore, editRound, editEventType) : null),
    [editingMeta, editScore, editRound, editEventType]
  );

  const editTriggersReportRefresh = Boolean(
    boutDetail &&
      (editFencer.trim().toLowerCase() !== boutDetail.fencer_name.trim().toLowerCase() ||
        editOpponent.trim().toLowerCase() !== boutDetail.opponent_name.trim().toLowerCase())
  );

  async function handleSaveMetadata() {
    if (!boutDetail) return;
    if (!editTournamentName.trim() || !editOpponent.trim()) return;
    if (validateCombinedScoreString(editScore, editRound, editEventType)) return;
    const willRefreshReports = editTriggersReportRefresh;
    setSavingMeta(true);
    setMetaError(null);
    try {
      const updated = await patchBoutMetadata(boutDetail.id, {
        fencer_name: editFencer,
        opponent_name: editOpponent.trim(),
        opponent_handedness: editOppHand,
        fencer_side: editSide,
        tournament_event: `${editTournamentName.trim()} · ${editEventType} · ${editRound}`,
        bout_date: editDate || boutDetail.bout_date,
        final_score: editScore.trim(),
      });
      setBoutDetail(updated);
      setEditingMeta(false);
      setStatusMessage(
        willRefreshReports
          ? "Bout details, Bout Report, and Scouting Reports updated."
          : "Bout details updated."
      );
      await fetchBouts();
      await onDataChanged();
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : "Could not save bout details.");
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleTouchUpdate(
    touch: TouchRecord,
    updates: TouchPatchUpdates
  ) {
    if (!boutDetail) return;
    setSavingTouchId(touch.id);
    try {
      const res = await patchTouch(boutDetail.id, touch.id, updates);
      setBoutDetail(res.bout);
      setEditedSinceSync(true);
      setStatusMessage("Touch saved. Click 'Update All Reports' to refresh Bout Report, Scouting Report, and Insights.");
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
      const res = await resynthesizeBoutDossier(boutDetail.id);
      if (res.bout) {
        setBoutDetail(res.bout);
      }
      setEditedSinceSync(false);
      setStatusMessage("Bout Report, Scouting Report, and Fencing Insights updated!");
      await fetchBouts();
      await onDataChanged();
    } finally {
      setResynthesizing(false);
    }
  }

  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<{ id: string; label: string } | null>(null);

  function requestDeleteBout(boutId: string, label: string) {
    setConfirmDeleteTarget({ id: boutId, label });
  }

  async function confirmDeleteBout() {
    if (!confirmDeleteTarget) return;
    const { id: boutId } = confirmDeleteTarget;
    setConfirmDeleteTarget(null);
    setDeletingBoutId(boutId);
    try {
      await deleteBout(boutId);
      if (selectedBoutId === boutId) {
        onSelectBout(null);
      }
      await fetchBouts();
      await onDataChanged();
    } finally {
      setDeletingBoutId(null);
    }
  }

  const deleteConfirmModal = confirmDeleteTarget ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
      onClick={() => setConfirmDeleteTarget(null)}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-1.5">
          <h3 className="text-base font-bold text-slate-900">Delete Bout Report?</h3>
          <p className="text-sm text-slate-600">
            Are you sure you want to delete <span className="font-semibold text-slate-900">{confirmDeleteTarget.label}</span>? This cannot be undone.
          </p>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmDeleteTarget(null)}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirmDeleteBout()}
            className="rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
          >
            Delete Bout
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  async function handleEmailBout() {
    if (!boutDetail) return;
    setSendingEmail(true);
    setEmailError(null);
    try {
      const res = await emailBoutReport(boutDetail.id);
      setStatusMessage(`HTML Bout Report emailed to ${res.sent_to}!`);
    } catch (err) {
      setEmailError(err instanceof Error ? err.message : "Could not send email.");
    } finally {
      setSendingEmail(false);
    }
  }

  if (selectedBoutId) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectBout(null)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="w-4 h-4" /> Back to Bout Library
          </button>

          {boutDetail ? (
            <div className="flex flex-wrap items-center gap-2">
              {boutDetail.clip_filenames && boutDetail.clip_filenames.length > 0 ? (
                boutDetail.clip_filenames.length === 1 ? (
                  <a
                    href={buildGooglePhotosSearchUrl(boutDetail.clip_filenames[0])}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition"
                  >
                    <Video className="w-3.5 h-3.5 text-sky-600" />
                    Google Photos
                    <ExternalLink className="w-3 h-3 text-slate-400" />
                  </a>
                ) : (
                  <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700">
                    <Video className="w-3.5 h-3.5 text-sky-600 mr-0.5" />
                    <span className="hidden sm:inline text-slate-500 mr-0.5">Photos:</span>
                    {boutDetail.clip_filenames.map((fname, idx) => (
                      <a
                        key={`${fname}-${idx}`}
                        href={buildGooglePhotosSearchUrl(fname)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-800 hover:bg-sky-100 font-mono text-[11px] font-bold transition"
                      >
                        P{idx + 1}
                      </a>
                    ))}
                  </div>
                )
              ) : null}
              <button
                type="button"
                disabled={sendingEmail}
                onClick={() => void handleEmailBout()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
              >
                {sendingEmail ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-600" />
                ) : (
                  <Mail className="w-3.5 h-3.5 text-slate-600" />
                )}
                {sendingEmail ? "Sending..." : "Email Report"}
              </button>
              <button
                type="button"
                onClick={() => onOpenOpponent(boutDetail.opponent_id, boutDetail.fencer_name)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <UserCheck className="w-4 h-4 text-sky-700" />
                Go to Scouting Report
              </button>
              <button
                type="button"
                disabled={deletingBoutId === boutDetail.id}
                onClick={() =>
                  requestDeleteBout(
                    boutDetail.id,
                    `${boutDetail.fencer_name} vs. ${boutDetail.opponent_name}`
                  )
                }
                title="Delete bout report"
                aria-label="Delete bout report"
                className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2 text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 transition disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ) : null}
        </div>

        {emailError ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800">
            {emailError}
          </div>
        ) : null}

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
              {editingMeta ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Edit Bout Details
                    </h3>
                    <button
                      type="button"
                      onClick={() => setEditingMeta(false)}
                      className="p-1 text-slate-400 hover:text-slate-700"
                      aria-label="Cancel editing"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Fencer
                      </label>
                      <select
                        value={editFencer}
                        onChange={(e) => setEditFencer(e.target.value)}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      >
                        {fencers.map((f) => (
                          <option key={f.id} value={f.name}>
                            {f.name}
                          </option>
                        ))}
                        {!fencers.some((f) => f.name === editFencer) && editFencer ? (
                          <option value={editFencer}>{editFencer}</option>
                        ) : null}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Opponent
                      </label>
                      <select
                        value={editOpponent}
                        onChange={(e) => {
                          const name = e.target.value;
                          setEditOpponent(name);
                          const matched = opponents.find((o) => o.name === name);
                          if (matched) setEditOppHand(matched.handedness);
                        }}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      >
                        {sortOpponentsByLastName(opponents).map((o) => (
                          <option key={o.id} value={o.name}>
                            {parseOpponentName(o.name).display} ({o.handedness === "Left" ? "L" : "R"})
                          </option>
                        ))}
                        {!opponents.some((o) => o.name === editOpponent) && editOpponent ? (
                          <option value={editOpponent}>
                            {editOpponent} ({editOppHand === "Left" ? "L" : "R"})
                          </option>
                        ) : null}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-6">
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Tournament Name
                      </label>
                      <input
                        type="text"
                        value={editTournamentName}
                        onChange={(e) => setEditTournamentName(e.target.value)}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Event Type
                      </label>
                      <select
                        value={editEventType}
                        onChange={(e) => setEditEventType(e.target.value)}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-2.5 text-sm"
                      >
                        {EVENT_TYPES.map((ev) => (
                          <option key={ev} value={ev}>
                            {ev}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Round
                      </label>
                      <select
                        value={editRound}
                        onChange={(e) => setEditRound(e.target.value)}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-2.5 text-sm"
                      >
                        {ROUNDS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Bout Date
                      </label>
                      <input
                        type="date"
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Fencer Side
                      </label>
                      <select
                        value={editSide}
                        onChange={(e) => {
                          const v = e.target.value;
                          setEditSide(v === "Right" ? "Right" : v === "Left" ? "Left" : "Auto");
                        }}
                        className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      >
                        <option value="Auto">Auto</option>
                        <option value="Left">Left</option>
                        <option value="Right">Right</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                        Final Score
                      </label>
                      <input
                        type="text"
                        value={editScore}
                        onChange={(e) => setEditScore(e.target.value)}
                        placeholder={editRound === "Pool" ? "e.g., 5-3" : "e.g., 15-11"}
                        aria-invalid={Boolean(editScoreError)}
                        className={`w-full min-h-[40px] rounded-xl border bg-white px-3 text-sm font-mono focus:outline-none focus:ring-2 ${
                          editScoreError
                            ? "border-rose-400 focus:ring-rose-500"
                            : "border-slate-300 focus:ring-sky-600"
                        }`}
                      />
                      {editScoreError ? (
                        <p className="mt-1 text-[11px] font-medium text-rose-600 leading-snug">
                          {editScoreError}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {metaError ? (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                      {metaError}
                    </div>
                  ) : null}

                  {editTriggersReportRefresh ? (
                    <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-xl px-3 py-2">
                      Changing Fencer or Opponent will automatically refresh this Bout Report, update the new Scouting Report, and reconcile the previous Scouting Report.
                    </p>
                  ) : null}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={savingMeta}
                      onClick={() => setEditingMeta(false)}
                      className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingMeta || Boolean(editScoreError)}
                      onClick={() => void handleSaveMetadata()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {savingMeta ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      {savingMeta && editTriggersReportRefresh
                        ? "Updating Reports..."
                        : savingMeta
                        ? "Saving..."
                        : "Save Changes"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                        {boutDetail.tournament_event} ·{" "}
                        <span className="font-mono whitespace-nowrap">{boutDetail.bout_date}</span>
                      </p>
                      <button
                        type="button"
                        onClick={() => openEditMetadata(boutDetail)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                    </div>
                    <h2 className="text-xl font-bold tracking-tight text-slate-900 mt-1">
                      {boutDetail.fencer_name} vs. {boutDetail.opponent_name}
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      {boutDetail.fencer_side === "Left" || boutDetail.fencer_side === "Right"
                        ? `${boutDetail.fencer_name} on ${boutDetail.fencer_side} · `
                        : ""}
                      Opponent {boutDetail.opponent_handedness}-handed
                    </p>
                  </div>

                  {(() => {
                    const { mainScore, periodScores } = splitFinalScore(boutDetail.final_score);
                    const touchScore = `${boutDetail.touches_for}-${boutDetail.touches_against}`;
                    const showSeparateScore = Boolean(mainScore);
                    const outcomeLabel =
                      boutDetail.outcome === "W"
                        ? showSeparateScore
                          ? "WIN"
                          : `WIN (${touchScore})`
                        : boutDetail.outcome === "L"
                        ? showSeparateScore
                          ? "LOSS"
                          : `LOSS (${touchScore})`
                        : "";
                    return (
                      <div className="flex flex-col items-start sm:items-end gap-1 shrink-0">
                        <div className="flex items-center flex-nowrap gap-2">
                          {showSeparateScore ? (
                            <span className="font-mono text-lg font-bold bg-slate-100 text-slate-900 px-3 py-1 rounded-xl whitespace-nowrap">
                              {mainScore}
                            </span>
                          ) : null}
                          {outcomeLabel ? (
                            <span
                              className={`font-mono text-sm font-bold px-3 py-1.5 rounded-xl whitespace-nowrap ${
                                boutDetail.outcome === "W"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {outcomeLabel}
                            </span>
                          ) : null}
                        </div>
                        {periodScores ? (
                          <span className="font-mono text-xs text-slate-500">
                            {periodScores}
                          </span>
                        ) : null}
                      </div>
                    );
                  })()}
                </div>
              )}

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Executive Summary
                </h3>
                <p className="text-sm leading-relaxed text-slate-800">{boutDetail.bout_summary}</p>
              </div>

              {/* Score Progression Chart (replaces Key Touches) */}
              {boutDetail.touches && boutDetail.touches.length > 0 ? (
                <ScoreProgressionChart
                  fencerName={boutDetail.fencer_name}
                  opponentName={boutDetail.opponent_name}
                  touches={boutDetail.touches}
                  finalScore={boutDetail.final_score}
                />
              ) : null}

              {/* For Next Time */}
              {boutDetail.for_next_time && boutDetail.for_next_time.length > 0 ? (
                <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-sky-900 mb-2.5">
                    For Next Time
                  </h3>
                  <ul className="space-y-2.5 text-sm text-slate-800 list-disc pl-4">
                    {boutDetail.for_next_time.map((item, i) => {
                      const colonIdx = item.indexOf(":");
                      if (colonIdx > 0 && colonIdx < 90) {
                        const title = item.slice(0, colonIdx);
                        const detail = item.slice(colonIdx + 1).trim();
                        return (
                          <li key={i} className="leading-relaxed">
                            <span className="font-semibold text-slate-900">{title}:</span>{" "}
                            <span>{detail}</span>
                          </li>
                        );
                      }
                      return (
                        <li key={i} className="leading-relaxed">
                          {item}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}

              {/* Tactical vs Execution Error Breakdown Bar */}
              {(() => {
                const tac = boutDetail.tactical_touch_errors || 0;
                const exe = boutDetail.execution_touch_errors || 0;
                const errTotal = tac + exe;
                if (errTotal === 0) return null;
                const tacPct = Math.round((tac / errTotal) * 100);
                const exePct = 100 - tacPct;
                return (
                  <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Tactical vs. Execution Errors
                      </h3>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                        <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-800 font-semibold">
                          Tactical {tacPct}% ({tac})
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 font-semibold">
                          Execution {exePct}% ({exe})
                        </span>
                      </div>
                    </div>
                    <div className="h-3 rounded-full bg-slate-100 overflow-hidden flex">
                      <div
                        className="bg-rose-600 h-full"
                        style={{ width: `${tacPct}%` }}
                        title={`Tactical: ${tac} (${tacPct}%)`}
                      />
                      <div
                        className="bg-amber-500 h-full"
                        style={{ width: `${exePct}%` }}
                        title={`Execution: ${exe} (${exePct}%)`}
                      />
                    </div>
                  </div>
                );
              })()}

              {/* Performance by Strip Zone (Bout-Level) */}
              {boutDetail.touches && boutDetail.touches.length > 0 ? (
                <>
                  <StripZonePerformance
                    zones={computeStripZoneStats(boutDetail.touches)}
                    subtitle={`Touches scored vs. received by strip zone in this bout (${boutDetail.fencer_name}'s perspective)`}
                    variant="embedded"
                  />
                  <PhasePerformance
                    phases={computePhaseStats(boutDetail.touches)}
                    subtitle={`Touches scored vs. received by tactical phase in this bout`}
                    variant="embedded"
                  />
                  {!isPoolEvent(boutDetail.tournament_event) ? (
                    <MomentumClutchStats
                      stats={computeMomentumStats(boutDetail.touches, false)}
                      subtitle="Score-state performance, bounce-back rate, and period splits in this bout"
                      variant="embedded"
                    />
                  ) : null}
                </>
              ) : null}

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

            {/* Built-in Bout Video Player (for bouts with persisted GCS clips) */}
            {(boutDetail.video_clip_count ?? 0) > 0 ? (
              <section
                ref={videoSectionRef}
                className="bg-white border border-strip-hairline rounded-2xl shadow-sm overflow-hidden"
              >
                <div className="px-5 py-3.5 sm:px-6 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Video className="w-4 h-4 text-sky-600" />
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Bout Video</h3>
                      <p className="text-[11px] text-slate-500">
                        Tap any play icon in the Touch Log below to jump 3s before that touch
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {(boutDetail.video_clip_count ?? 0) > 1 ? (
                      <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-slate-300 bg-slate-200/85">
                        {Array.from({ length: boutDetail.video_clip_count ?? 0 }, (_, idx) => {
                          const clipNum = idx + 1;
                          const active = activeVideoClip === clipNum;
                          return (
                            <button
                              key={clipNum}
                              type="button"
                              onClick={() => {
                                pendingSeekRef.current = null;
                                setActiveVideoClip(clipNum);
                                setShowVideoPlayer(true);
                              }}
                              className={`h-7 px-2.5 rounded-md text-xs font-semibold transition ${
                                active
                                  ? "bg-[#131a2d] text-white shadow-sm"
                                  : "bg-[#dbe3f2] text-[#131a2d] hover:bg-[#cbd7ec]"
                              }`}
                            >
                              P{clipNum}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setShowVideoPlayer((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                    >
                      {showVideoPlayer ? (
                        <>
                          Hide <ChevronUp className="w-3.5 h-3.5" />
                        </>
                      ) : (
                        <>
                          Show <ChevronDown className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                  </div>
                </div>
                {showVideoPlayer ? (
                  <div className="px-4 pb-4 sm:px-6 sm:pb-5">
                    <video
                      ref={videoRef}
                      key={`${boutDetail.id}-clip-${activeVideoClip}`}
                      src={`/api/bouts/${boutDetail.id}/video/${activeVideoClip}`}
                      controls
                      playsInline
                      preload="metadata"
                      onLoadedMetadata={(e) => {
                        if (pendingSeekRef.current !== null) {
                          const seekTo = pendingSeekRef.current;
                          pendingSeekRef.current = null;
                          e.currentTarget.currentTime = seekTo;
                          void e.currentTarget.play().catch(() => {});
                        }
                      }}
                      className="w-full max-h-[420px] rounded-xl bg-black"
                    />
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Collapsible Touch-by-Touch Editable Log (hidden by default) */}
            <section className="bg-white border border-strip-hairline rounded-2xl shadow-sm overflow-hidden">
              <div className="w-full px-5 py-4 sm:px-6 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setShowTouchLog((v) => !v)}
                  className="flex-1 min-w-[200px] text-left group"
                >
                  <h3 className="text-base font-bold text-slate-900 group-hover:text-slate-700 transition">
                    Touch-by-Touch Log ({boutDetail.touches.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    {showTouchLog
                      ? "Edit result, habit, error type, or summary inline and resolve any flagged touches."
                      : "Click to expand individual touches and inline editor."}
                  </p>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  {boutDetail.verification_count > 0 ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {boutDetail.verification_count} flagged for review
                    </span>
                  ) : null}
                  <button
                    type="button"
                    disabled={resynthesizing}
                    onClick={() => void handleResynthesize()}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition ${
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
                    {resynthesizing ? "Updating..." : "Update All Reports"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTouchLog((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                  >
                    {showTouchLog ? (
                      <>
                        Hide <ChevronUp className="w-3.5 h-3.5" />
                      </>
                    ) : (
                      <>
                        Expand <ChevronDown className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </div>
              </div>

              {showTouchLog ? (
                <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-1 space-y-3 border-t border-slate-100">
                  {boutDetail.touches.map((touch) => (
                    <TouchEditorRow
                      key={touch.id}
                      touch={touch}
                      saving={savingTouchId === touch.id}
                      onSave={(updates) => handleTouchUpdate(touch, updates)}
                      onJumpToVideo={
                        (boutDetail.video_clip_count ?? 0) > 0
                          ? () => handleJumpToTouch(touch)
                          : undefined
                      }
                    />
                  ))}
                </div>
              ) : null}
            </section>
          </>
        )}
        {deleteConfirmModal}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Sticky Compact Filter Bar + Expandable Search & Filters */}
      <section className="sticky top-14 z-20 -mx-4 sm:-mx-6 -mt-5 sm:-mt-6 px-4 sm:px-6 py-2 bg-slate-100/95 backdrop-blur border-b border-slate-300/80 shadow-sm space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div
            role="radiogroup"
            aria-label="Filter by fencer"
            className="inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-slate-300 bg-slate-200/85 shrink-0"
          >
            {fencerFilterOptions.map((opt) => {
              const active =
                fencerFilterOptions.length === 1 || filterFencer === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setFilterFencer(opt.value)}
                  className={`h-7 px-2.5 sm:px-3 rounded-md text-xs font-semibold whitespace-nowrap transition ${
                    active
                      ? "bg-[#131a2d] text-white shadow-sm"
                      : "bg-[#dbe3f2] text-[#131a2d] hover:bg-[#cbd7ec]"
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
              aria-expanded={showSearch || Boolean(filterOpponent)}
              onClick={() => {
                const next = !showSearch;
                setShowSearch(next);
                if (next) {
                  window.setTimeout(() => searchInputRef.current?.focus(), 0);
                }
              }}
              className={`h-8 inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold shadow-xs transition ${
                showSearch || filterOpponent
                  ? "border-[#131a2d] bg-[#131a2d] text-white"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Search</span>
              {filterOpponent && !showSearch ? (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className={`h-8 inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold shadow-xs transition ${
                showAdvanced || activeAdvancedCount > 0
                  ? "border-[#131a2d] bg-[#131a2d] text-white"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters</span>
              {activeAdvancedCount > 0 ? (
                <span className="font-mono text-[10px] bg-white/20 text-white px-1.5 rounded-full">
                  {activeAdvancedCount}
                </span>
              ) : null}
              {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {showSearch || filterOpponent ? (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              id="lib-opp"
              type="text"
              aria-label="Search opponent"
              value={filterOpponent}
              onChange={(e) => setFilterOpponent(e.target.value)}
              placeholder="Search opponent name..."
              className="w-full h-9 rounded-lg border border-slate-300 bg-white pl-8 pr-8 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 shadow-xs focus:outline-none focus:ring-2 focus:ring-sky-600"
            />
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setFilterOpponent("");
                setShowSearch(false);
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : null}

        {showAdvanced ? (
          <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label htmlFor="lib-tournament" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Tournament Name
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
                <input
                  id="lib-tournament"
                  type="text"
                  value={tournamentQuery}
                  onChange={(e) => setTournamentQuery(e.target.value)}
                  placeholder="e.g., Dec SYC"
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white pl-8 pr-3 text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="lib-round" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Round Type
              </label>
              <select
                id="lib-round"
                value={roundFilter}
                onChange={(e) => setRoundFilter(e.target.value as "all" | "pools" | "de")}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
              >
                <option value="all">All (Pools &amp; DE)</option>
                <option value="pools">Pools</option>
                <option value="de">DE</option>
              </select>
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
                Needs Verification
              </label>
            </div>
          </div>
        ) : null}
      </section>

      {/* Bouts List */}
      {loadingList ? (
        <div className="bg-white border border-strip-hairline rounded-2xl p-10 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading bout library...
        </div>
      ) : filteredBouts.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-sm text-slate-500">
          No analyzed bouts match the selected filters yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredBouts.map((bout) => (
            <div
              key={bout.id}
              onClick={() => onSelectBout(bout.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectBout(bout.id);
                }
              }}
              className="text-left bg-white border border-strip-hairline rounded-2xl p-5 shadow-sm hover:border-slate-400 transition space-y-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {bout.tournament_event} ·{" "}
                    <span className="font-mono whitespace-nowrap">{bout.bout_date}</span>
                  </p>
                  <h3 className="text-base font-bold text-slate-900 mt-0.5 break-words">
                    {bout.fencer_name} vs. {bout.opponent_name}
                  </h3>
                </div>
                {(() => {
                  const { mainScore } = splitFinalScore(bout.final_score);
                  return (
                    <div className="flex items-center flex-nowrap gap-1.5 shrink-0">
                      {mainScore ? (
                        <span className="font-mono text-xs font-bold bg-slate-100 px-2.5 py-1 rounded-lg text-slate-900 whitespace-nowrap">
                          {mainScore}
                        </span>
                      ) : null}
                      {bout.outcome ? (
                        <span
                          className={`font-mono text-xs font-bold px-2 py-1 rounded-lg whitespace-nowrap ${
                            bout.outcome === "W"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {bout.outcome}
                        </span>
                      ) : null}
                    </div>
                  );
                })()}
              </div>

              <p className="text-sm text-slate-600 line-clamp-2">{bout.bout_summary}</p>

              {(() => {
                const tac = bout.tactical_touch_errors || 0;
                const exe = bout.execution_touch_errors || 0;
                const errTotal = tac + exe;
                const tacPct = errTotal > 0 ? Math.round((tac / errTotal) * 100) : 0;
                const exePct = errTotal > 0 ? 100 - tacPct : 0;
                return (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="bg-rose-50 text-rose-800 font-mono px-2 py-0.5 rounded tabular-nums">
                        Tactical: {tac}{errTotal > 0 ? ` (${tacPct}%)` : ""}
                      </span>
                      <span className="bg-amber-50 text-amber-800 font-mono px-2 py-0.5 rounded tabular-nums">
                        Execution: {exe}{errTotal > 0 ? ` (${exePct}%)` : ""}
                      </span>
                      {bout.verification_count > 0 ? (
                        <span className="inline-flex items-center gap-1 bg-amber-100 text-amber-900 font-semibold px-2 py-0.5 rounded">
                          <AlertTriangle className="w-3 h-3" /> {bout.verification_count} verify
                        </span>
                      ) : null}
                      {bout.clip_filenames && bout.clip_filenames.length > 0 ? (
                        bout.clip_filenames.length === 1 ? (
                          <a
                            href={buildGooglePhotosSearchUrl(bout.clip_filenames[0])}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={`Open ${bout.clip_filenames[0]} in Google Photos`}
                            className="inline-flex items-center gap-1 rounded bg-sky-50 border border-sky-200 px-2 py-0.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 transition"
                          >
                            <Video className="w-3 h-3" />
                            Photos
                            <ExternalLink className="w-2.5 h-2.5 opacity-70" />
                          </a>
                        ) : (
                          <span
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800"
                          >
                            <Video className="w-3 h-3 shrink-0" />
                            {bout.clip_filenames.map((fname, idx) => (
                              <a
                                key={`${fname}-${idx}`}
                                href={buildGooglePhotosSearchUrl(fname)}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Open Period ${idx + 1} (${fname}) in Google Photos`}
                                className="px-1 rounded bg-white/80 hover:bg-sky-200/70 font-mono text-[10px] font-bold text-sky-900 transition"
                              >
                                P{idx + 1}
                              </a>
                            ))}
                          </span>
                        )
                      ) : null}
                      {(bout.video_clip_count ?? 0) > 0 ? (
                        <span
                          title="Compressed video saved for in-app playback"
                          className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800"
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          Video
                        </span>
                      ) : null}
                      <button
                        type="button"
                        disabled={deletingBoutId === bout.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          requestDeleteBout(
                            bout.id,
                            `${bout.fencer_name} vs. ${bout.opponent_name}`
                          );
                        }}
                        title="Delete bout report"
                        aria-label="Delete bout report"
                        className="ml-auto p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {errTotal > 0 ? (
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden flex">
                        <div
                          className="bg-rose-600 h-full"
                          style={{ width: `${tacPct}%` }}
                          title={`Tactical: ${tac} (${tacPct}%)`}
                        />
                        <div
                          className="bg-amber-500 h-full"
                          style={{ width: `${exePct}%` }}
                          title={`Execution: ${exe} (${exePct}%)`}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })()}
            </div>
          ))}
        </div>
      )}
      {deleteConfirmModal}
    </div>
  );
}

type TouchPatchUpdates = Partial<
  Pick<
    TouchRecord,
    | "period"
    | "timestamp"
    | "score_before"
    | "opp_tendency"
    | "result"
    | "habit_tag"
    | "error_type"
    | "action_summary"
    | "needs_verification"
    | "strip_zone"
    | "phase"
    | "action_type"
    | "target_line"
  >
>;

interface TouchEditorRowProps {
  touch: TouchRecord;
  saving: boolean;
  onSave: (updates: TouchPatchUpdates) => Promise<void>;
  onJumpToVideo?: () => void;
}

function TouchEditorRow({ touch, saving, onSave, onJumpToVideo }: TouchEditorRowProps) {
  const [timestampDraft, setTimestampDraft] = useState(touch.timestamp);
  const [scoreBeforeDraft, setScoreBeforeDraft] = useState(touch.score_before ?? "");
  const [oppTendencyDraft, setOppTendencyDraft] = useState(touch.opp_tendency ?? "");
  const [summaryDraft, setSummaryDraft] = useState(touch.action_summary);

  useEffect(() => {
    setTimestampDraft(touch.timestamp);
  }, [touch.timestamp]);

  useEffect(() => {
    setScoreBeforeDraft(touch.score_before ?? "");
  }, [touch.score_before]);

  useEffect(() => {
    setOppTendencyDraft(touch.opp_tendency ?? "");
  }, [touch.opp_tendency]);

  useEffect(() => {
    setSummaryDraft(touch.action_summary);
  }, [touch.action_summary]);

  const isFor = touch.result === "touch_for";

  function commitTimestamp() {
    const cleaned = timestampDraft.trim();
    if (cleaned && cleaned !== touch.timestamp) {
      void onSave({ timestamp: cleaned });
    } else if (!cleaned) {
      setTimestampDraft(touch.timestamp);
    }
  }

  function commitScoreBefore() {
    const cleaned = scoreBeforeDraft.trim();
    const current = (touch.score_before ?? "").trim();
    if (cleaned !== current) {
      void onSave({ score_before: cleaned });
    }
  }

  function commitOppTendency() {
    const cleaned = oppTendencyDraft.trim();
    const current = (touch.opp_tendency ?? "").trim();
    if (cleaned !== current) {
      void onSave({ opp_tendency: cleaned });
    }
  }

  function handleResolveVerification() {
    const updates: TouchPatchUpdates = { needs_verification: false };
    const cleanTs = timestampDraft.trim();
    if (cleanTs && cleanTs !== touch.timestamp) {
      updates.timestamp = cleanTs;
    }
    const cleanScore = scoreBeforeDraft.trim();
    if (cleanScore !== (touch.score_before ?? "").trim()) {
      updates.score_before = cleanScore;
    }
    const cleanOpp = oppTendencyDraft.trim();
    if (cleanOpp !== (touch.opp_tendency ?? "").trim()) {
      updates.opp_tendency = cleanOpp;
    }
    const cleanSummary = summaryDraft.trim();
    if (cleanSummary && cleanSummary !== touch.action_summary) {
      updates.action_summary = cleanSummary;
    }
    void onSave(updates);
  }

  return (
    <div
      className={`rounded-xl border p-3.5 transition space-y-2.5 ${
        touch.needs_verification
          ? "border-amber-300 bg-amber-50/40"
          : isFor
          ? "border-emerald-200 bg-emerald-50/20"
          : "border-rose-200 bg-rose-50/20"
      }`}
    >
      {/* Row 1: Period, Timestamp, Score Before, Strip Zone, Phase, Action, Target, Opponent Tendency & Verification */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
        <div className="flex flex-wrap lg:flex-nowrap items-center gap-1.5 min-w-0 flex-1">
          <select
            aria-label="Period"
            value={touch.period >= 4 ? 4 : touch.period}
            disabled={saving}
            onChange={(e) => void onSave({ period: Number(e.target.value) })}
            className="h-7 shrink-0 rounded-md bg-slate-900 text-white font-mono text-[11px] font-bold px-1.5 border border-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
          >
            <option value={1}>P1</option>
            <option value={2}>P2</option>
            <option value={3}>P3</option>
            <option value={4}>PRIO</option>
          </select>

          <input
            type="text"
            aria-label="Timestamp"
            value={timestampDraft}
            disabled={saving}
            placeholder="MM:SS"
            onChange={(e) => setTimestampDraft(e.target.value)}
            onBlur={commitTimestamp}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
            className="h-7 w-[54px] shrink-0 rounded-md border border-slate-300 bg-white px-1.5 font-mono text-[11px] font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-600"
          />

          {onJumpToVideo ? (
            <button
              type="button"
              onClick={onJumpToVideo}
              title={`Play video at ${touch.timestamp}`}
              aria-label={`Play video at ${touch.timestamp}`}
              className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md bg-[#131a2d] text-white hover:bg-sky-700 transition"
            >
              <Play className="w-3 h-3 fill-current" />
            </button>
          ) : null}

          <div className="inline-flex shrink-0 items-center rounded-md border border-slate-300 bg-white overflow-hidden h-7">
            <span className="px-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 bg-slate-50 border-r border-slate-200 h-full flex items-center">
              Before
            </span>
            <input
              type="text"
              aria-label="Score before touch"
              value={scoreBeforeDraft}
              disabled={saving}
              placeholder="0-0"
              onChange={(e) => setScoreBeforeDraft(e.target.value)}
              onBlur={commitScoreBefore}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              className="h-full w-[44px] px-1 font-mono text-[11px] text-slate-700 focus:outline-none"
            />
          </div>

          <select
            aria-label="Strip Zone"
            value={touch.strip_zone}
            disabled={saving}
            onChange={(e) => void onSave({ strip_zone: e.target.value as StripZone })}
            className="h-7 max-w-[140px] rounded-md border border-slate-300 bg-white px-1.5 text-[11px] font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-sky-600"
          >
            {STRIP_ZONES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Bout Phase"
            value={touch.phase}
            disabled={saving}
            onChange={(e) => void onSave({ phase: e.target.value as BoutPhase })}
            className="h-7 max-w-[140px] rounded-md border border-slate-300 bg-white px-1.5 text-[11px] text-slate-700 focus:outline-none focus:ring-2 focus:ring-sky-600"
          >
            {BOUT_PHASES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Blade Action"
            value={touch.action_type ?? ""}
            disabled={saving}
            onChange={(e) =>
              void onSave({
                action_type: e.target.value ? (e.target.value as ActionType) : null,
              })
            }
            className="h-7 max-w-[136px] rounded-md border border-slate-300 bg-white px-1.5 text-[11px] text-slate-700 focus:outline-none focus:ring-2 focus:ring-sky-600"
          >
            <option value="">Action: —</option>
            {ACTION_TYPE_OPTIONS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Target Line"
            value={touch.target_line ?? ""}
            disabled={saving}
            onChange={(e) =>
              void onSave({
                target_line: e.target.value ? (e.target.value as TargetLine) : null,
              })
            }
            className="h-7 max-w-[114px] rounded-md border border-slate-300 bg-white px-1.5 text-[11px] text-slate-700 focus:outline-none focus:ring-2 focus:ring-sky-600"
          >
            <option value="">Target: —</option>
            {TARGET_LINE_OPTIONS.map((tl) => (
              <option key={tl.value} value={tl.value}>
                {tl.label}
              </option>
            ))}
          </select>

          <div className="inline-flex items-center rounded-md border border-sky-200 bg-sky-50/70 overflow-hidden h-7 min-w-[110px] flex-1 max-w-[200px]">
            <span className="px-1.5 text-[10px] font-mono font-semibold text-sky-700 border-r border-sky-200 h-full flex items-center shrink-0">
              opp:
            </span>
            <input
              type="text"
              aria-label="Opponent tendency"
              value={oppTendencyDraft}
              disabled={saving}
              placeholder="tendency"
              onChange={(e) => setOppTendencyDraft(e.target.value)}
              onBlur={commitOppTendency}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              className="h-full w-full min-w-0 bg-transparent px-1.5 font-mono text-[11px] text-sky-900 placeholder:text-sky-400 focus:outline-none"
            />
          </div>
        </div>

        {touch.needs_verification ? (
          <div className="order-first lg:order-none inline-flex items-center justify-between lg:justify-end gap-1.5 shrink-0">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
              <AlertTriangle className="w-3 h-3" />
              Needs verification
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={handleResolveVerification}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition"
            >
              <Check className="w-3 h-3" />
              Resolve
            </button>
          </div>
        ) : null}
      </div>

      {/* Row 2: Result, Error Type, Habit Tag, Action Summary */}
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
            <option value="touch_for">Touch Scored (Green)</option>
            <option value="touch_against">Touch Received (Red)</option>
          </select>
        </div>

        <div className="md:col-span-2">
          <select
            aria-label="Error Type"
            value={(touch.error_type as string) === "both" ? "tactical" : touch.error_type}
            disabled={saving}
            onChange={(e) => void onSave({ error_type: e.target.value as ErrorType })}
            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
          >
            <option value="none">Error: None</option>
            <option value="tactical">Tactical Error</option>
            <option value="execution">Execution Error</option>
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
