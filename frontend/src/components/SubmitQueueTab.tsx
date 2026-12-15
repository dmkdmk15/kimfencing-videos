import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import {
  cancelJob,
  createFencer,
  createPickerSession,
  deleteJob,
  pollPickerSession,
  retryJob,
  uploadLocalBoutVideos,
} from "../api";
import type {
  AnalysisJob,
  BoutMetadataPayload,
  Fencer,
  JobStatus,
  OpponentSummary,
  PickerSessionResponse,
} from "../types";

interface SubmitQueueTabProps {
  fencers: Fencer[];
  opponents: OpponentSummary[];
  jobs: AnalysisJob[];
  onRefreshFencers: () => Promise<void>;
  onRefreshJobs: () => Promise<void>;
  onOpenBout: (boutId: string) => void;
  onOpenOpponent: (opponentId: number) => void;
}

const PIPELINE_STEPS: { key: JobStatus; label: string }[] = [
  { key: "downloading", label: "Downloading" },
  { key: "downloaded", label: "Downloaded (Queued)" },
  { key: "compressing", label: "Compressing" },
  { key: "analyzing", label: "Analyzing" },
  { key: "updating_dossier", label: "Updating Dossier" },
  { key: "complete", label: "Complete" },
];

function getStepIndex(status: JobStatus): number {
  const idx = PIPELINE_STEPS.findIndex((s) => s.key === status);
  return idx >= 0 ? idx : 0;
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function SubmitQueueTab({
  fencers,
  opponents,
  jobs,
  onRefreshFencers,
  onRefreshJobs,
  onOpenBout,
  onOpenOpponent,
}: SubmitQueueTabProps) {
  const [fencerName, setFencerName] = useState<string>(fencers[0]?.name ?? "Rylie Kim");
  const [opponentName, setOpponentName] = useState<string>("");
  const [opponentHandedness, setOpponentHandedness] = useState<"Right" | "Left">("Right");
  const [fencerSide, setFencerSide] = useState<"Left" | "Right">("Left");
  const [visualIdentifier, setVisualIdentifier] = useState<string>("");
  const [tournamentEvent, setTournamentEvent] = useState<string>("");
  const [finalScore, setFinalScore] = useState<string>("");
  const [boutDate, setBoutDate] = useState<string>(getTodayIso());

  const [showOppSuggestions, setShowOppSuggestions] = useState(false);
  const [showAddFencer, setShowAddFencer] = useState(false);
  const [newFencerName, setNewFencerName] = useState("");
  const [newFencerHand, setNewFencerHand] = useState<"Right" | "Left">("Right");

  const [activePicker, setActivePicker] = useState<PickerSessionResponse | null>(null);
  const [pickerStatusText, setPickerStatusText] = useState<string | null>(null);
  const [queuedNotice, setQueuedNotice] = useState<{ jobId: string; opponent: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingLocal, setUploadingLocal] = useState(false);
  const [showLocalUpload, setShowLocalUpload] = useState(false);
  const [localFiles, setLocalFiles] = useState<File[]>([]);

  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (fencers.length > 0 && !fencers.some((f) => f.name === fencerName)) {
      setFencerName(fencers[0].name);
    }
  }, [fencers, fencerName]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const matchedOpponent = useMemo(() => {
    const clean = opponentName.trim().toLowerCase();
    if (!clean) return null;
    return opponents.find((o) => o.name.toLowerCase() === clean) ?? null;
  }, [opponents, opponentName]);

  const filteredOpponents = useMemo(() => {
    const clean = opponentName.trim().toLowerCase();
    if (!clean) return opponents.slice(0, 6);
    return opponents.filter((o) => o.name.toLowerCase().includes(clean)).slice(0, 8);
  }, [opponents, opponentName]);

  function validateForm(): BoutMetadataPayload | null {
    if (!fencerName.trim()) {
      setErrorMsg("Please choose a fencer.");
      return null;
    }
    if (!opponentName.trim()) {
      setErrorMsg("Please enter the opponent's name.");
      return null;
    }
    if (!tournamentEvent.trim()) {
      setErrorMsg("Please enter the tournament / event & round (e.g., Dec SYC - T16).");
      return null;
    }
    setErrorMsg(null);
    return {
      fencer_name: fencerName.trim(),
      opponent_name: opponentName.trim(),
      opponent_handedness: opponentHandedness,
      fencer_side: fencerSide,
      visual_identifier: visualIdentifier.trim(),
      tournament_event: tournamentEvent.trim(),
      final_score: finalScore.trim(),
      bout_date: boutDate || getTodayIso(),
    };
  }

  async function handleStartPicker() {
    const payload = validateForm();
    if (!payload) return;
    setSubmitting(true);
    setQueuedNotice(null);
    try {
      const session = await createPickerSession(payload);
      setActivePicker(session);
      setPickerStatusText(
        "Google Photos opened in a new tab. Waiting for your selection..."
      );
      window.open(session.autocloseUri, "_blank", "noopener,noreferrer");

      const deadline = Date.now() + session.timeoutInSec * 1000;
      const pollOnce = async (delayMs: number) => {
        if (Date.now() > deadline) {
          setActivePicker(null);
          setPickerStatusText(null);
          setErrorMsg("Google Photos Picker session timed out. Please try again.");
          return;
        }
        try {
          const result = await pollPickerSession(session.sessionId);
          if (result.mediaItemsSet && result.jobId) {
            setActivePicker(null);
            setPickerStatusText(null);
            setQueuedNotice({ jobId: result.jobId, opponent: payload.opponent_name });
            await onRefreshJobs();
            return;
          }
          const nextDelay = result.pollIntervalMs || delayMs || 3000;
          pollTimerRef.current = window.setTimeout(() => void pollOnce(nextDelay), nextDelay);
        } catch (err) {
          setActivePicker(null);
          setPickerStatusText(null);
          setErrorMsg(err instanceof Error ? err.message : "Failed while polling Google Photos Picker.");
        }
      };

      pollTimerRef.current = window.setTimeout(
        () => void pollOnce(session.pollIntervalMs),
        session.pollIntervalMs
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not start Google Photos Picker session.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLocalUploadSubmit() {
    const payload = validateForm();
    if (!payload) return;
    if (localFiles.length === 0) {
      setErrorMsg("Select one or more bout video files first.");
      return;
    }
    setUploadingLocal(true);
    setQueuedNotice(null);
    try {
      const res = await uploadLocalBoutVideos(payload, localFiles);
      setLocalFiles([]);
      setShowLocalUpload(false);
      setQueuedNotice({ jobId: res.jobId, opponent: payload.opponent_name });
      await onRefreshJobs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploadingLocal(false);
    }
  }

  async function handleAddFencer() {
    const clean = newFencerName.trim();
    if (!clean) return;
    try {
      const created = await createFencer({
        name: clean,
        handedness: newFencerHand,
      });
      await onRefreshFencers();
      setFencerName(created.name);
      setNewFencerName("");
      setShowAddFencer(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to add fencer.");
    }
  }

  async function handleRetry(jobId: string) {
    try {
      await retryJob(jobId);
      await onRefreshJobs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not retry job.");
    }
  }

  async function handleCancelJob(jobId: string) {
    try {
      await cancelJob(jobId);
      await onRefreshJobs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not cancel job.");
    }
  }

  async function handleDeleteJob(jobId: string) {
    try {
      await deleteJob(jobId);
      await onRefreshJobs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not delete job.");
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Bout Metadata Submission Card */}
      <section className="lg:col-span-7 bg-white border border-strip-hairline rounded-2xl p-5 sm:p-6 shadow-sm">
        <div className="flex items-start justify-between gap-3 mb-5">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900">
              New Bout Analysis
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Pick all periods for a bout from Google Photos — processing runs automatically in the background.
            </p>
          </div>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800"
          >
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        ) : null}

        {queuedNotice ? (
          <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              Set &amp; Forget: Bout vs. {queuedNotice.opponent} queued!
            </div>
            <p className="text-xs text-emerald-800 mt-1">
              Job <span className="font-mono">{queuedNotice.jobId.slice(0, 8)}</span> is downloading clips server-to-server now. You can safely close your phone browser.
            </p>
          </div>
        ) : null}

        <div className="space-y-4">
          {/* Fencer Selector */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="fencer-select" className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Fencer Name
              </label>
              <button
                type="button"
                onClick={() => setShowAddFencer((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:text-sky-900"
              >
                <Plus className="w-3.5 h-3.5" /> Add Fencer
              </button>
            </div>
            <select
              id="fencer-select"
              value={fencerName}
              onChange={(e) => setFencerName(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
            >
              {fencers.map((f) => (
                <option key={f.id} value={f.name}>
                  {f.name} ({f.age_categories || f.handedness})
                </option>
              ))}
            </select>

            {showAddFencer ? (
              <div className="mt-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={newFencerName}
                  onChange={(e) => setNewFencerName(e.target.value)}
                  placeholder="Full fencer name"
                  className="flex-1 min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
                <select
                  value={newFencerHand}
                  onChange={(e) => setNewFencerHand(e.target.value === "Left" ? "Left" : "Right")}
                  className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-sm"
                >
                  <option value="Right">Right-Handed</option>
                  <option value="Left">Left-Handed</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleAddFencer()}
                  className="min-h-[40px] rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Save
                </button>
              </div>
            ) : null}
          </div>

          {/* Opponent Autocomplete */}
          <div className="relative">
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="opponent-input" className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Opponent Name
              </label>
              {matchedOpponent ? (
                <button
                  type="button"
                  onClick={() => onOpenOpponent(matchedOpponent.id)}
                  className="text-xs font-mono font-semibold text-sky-700 hover:underline"
                >
                  H2H {matchedOpponent.record_label} · View Card
                </button>
              ) : null}
            </div>
            <input
              id="opponent-input"
              type="text"
              value={opponentName}
              onFocus={() => setShowOppSuggestions(true)}
              onBlur={() => window.setTimeout(() => setShowOppSuggestions(false), 180)}
              onChange={(e) => {
                setOpponentName(e.target.value);
                setShowOppSuggestions(true);
              }}
              placeholder="Start typing opponent name..."
              className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
            />
            {showOppSuggestions && filteredOpponents.length > 0 ? (
              <ul className="absolute z-20 left-0 right-0 mt-1 max-h-52 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg divide-y divide-slate-100">
                {filteredOpponents.map((opp) => (
                  <li key={opp.id}>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setOpponentName(opp.name);
                        setOpponentHandedness(opp.handedness);
                        setShowOppSuggestions(false);
                      }}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 flex items-center justify-between gap-2"
                    >
                      <span className="text-sm font-medium text-slate-900">{opp.name}</span>
                      <span className="text-xs font-mono text-slate-500">
                        {opp.handedness} · {opp.record_label} ({opp.bouts_count}b)
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {/* Segmented Controls: Opponent Handedness & Fencer Strip Side */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Opponent Handedness
              </span>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl">
                {(["Right", "Left"] as const).map((hand) => (
                  <button
                    key={hand}
                    type="button"
                    onClick={() => setOpponentHandedness(hand)}
                    className={`min-h-[40px] rounded-lg text-sm font-semibold transition ${
                      opponentHandedness === hand
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {hand}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Fencer Side on Strip
              </span>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl">
                {(["Left", "Right"] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setFencerSide(side)}
                    className={`min-h-[40px] rounded-lg text-sm font-semibold transition ${
                      fencerSide === side
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {side}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Tournament & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="tournament-input" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Tournament / Event &amp; Round
              </label>
              <input
                id="tournament-input"
                type="text"
                value={tournamentEvent}
                onChange={(e) => setTournamentEvent(e.target.value)}
                placeholder="e.g., Dec SYC - T16"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>

            <div>
              <label htmlFor="bout-date-input" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Bout Date
              </label>
              <input
                id="bout-date-input"
                type="date"
                value={boutDate}
                onChange={(e) => setBoutDate(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>
          </div>

          {/* Visual Identifier & Score */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="visual-id-input" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Visual Identifier <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="visual-id-input"
                type="text"
                value={visualIdentifier}
                onChange={(e) => setVisualIdentifier(e.target.value)}
                placeholder="e.g., shorter fencer, white socks"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>

            <div>
              <label htmlFor="scores-input" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Final &amp; Period Scores <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="scores-input"
                type="text"
                value={finalScore}
                onChange={(e) => setFinalScore(e.target.value)}
                placeholder="e.g., 15-3; P1 10-2"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>
          </div>

          {/* Primary Google Photos Picker Action */}
          <div className="pt-2 space-y-3">
            <button
              type="button"
              disabled={submitting || Boolean(activePicker)}
              onClick={() => void handleStartPicker()}
              className="w-full min-h-[50px] inline-flex items-center justify-center gap-2.5 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60 transition"
            >
              {submitting || activePicker ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImagePlus className="w-4 h-4" />
              )}
              {activePicker
                ? "Waiting for Google Photos Selection..."
                : "Select Videos from Google Photos"}
            </button>

            {activePicker ? (
              <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950 space-y-2">
                <div className="flex items-center gap-2 font-medium">
                  <Loader2 className="w-4 h-4 animate-spin text-sky-700 shrink-0" />
                  <span>{pickerStatusText}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={activePicker.autocloseUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-800"
                  >
                    Open Google Photos Picker <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      if (pollTimerRef.current !== null) {
                        window.clearTimeout(pollTimerRef.current);
                      }
                      setActivePicker(null);
                      setPickerStatusText(null);
                    }}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 px-2 py-1.5"
                  >
                    Cancel Picker
                  </button>
                </div>
              </div>
            ) : null}

            {/* Secondary local upload fallback */}
            <div className="border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowLocalUpload((v) => !v)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                {showLocalUpload ? "Hide direct file upload" : "Or upload video clip(s) directly from device"}
              </button>

              {showLocalUpload ? (
                <div className="mt-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <input
                    type="file"
                    accept="video/*"
                    multiple
                    onChange={(e) => setLocalFiles(Array.from(e.target.files || []))}
                    className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-900 file:text-white hover:file:bg-slate-800"
                  />
                  {localFiles.length > 0 ? (
                    <p className="text-xs font-mono text-slate-600">
                      {localFiles.length} clip(s) ready:{" "}
                      {localFiles.map((f) => f.name).join(", ")}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    disabled={uploadingLocal || localFiles.length === 0}
                    onClick={() => void handleLocalUploadSubmit()}
                    className="min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                  >
                    {uploadingLocal ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    Queue Local Video(s)
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* Right: Live Pipeline Status Queue */}
      <section className="lg:col-span-5 bg-white border border-strip-hairline rounded-2xl p-5 sm:p-6 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900">
              Live Analysis Queue
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Stage 1 downloads concurrently; Stage 2 processes 1 bout at a time.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshJobs()}
            title="Refresh queue"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        {jobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-10 px-4 text-center text-sm text-slate-500">
            No queued or completed jobs yet. Submit a bout to begin automatic analysis.
          </div>
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => {
              const isFailed = job.status === "failed";
              const isComplete = job.status === "complete";
              const currentIdx = getStepIndex(job.status);

              return (
                <article
                  key={job.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        {job.metadata.fencer_name} vs. {job.metadata.opponent_name}
                      </p>
                      <p className="text-xs text-slate-500">
                        {job.metadata.tournament_event} ·{" "}
                        <span className="font-mono">{job.clip_count} clip(s)</span>
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
                        isComplete
                          ? "bg-emerald-100 text-emerald-800"
                          : isFailed
                          ? "bg-rose-100 text-rose-800"
                          : "bg-sky-100 text-sky-800"
                      }`}
                    >
                      {job.status.replace("_", " ")}
                    </span>
                  </div>

                  {/* 6-step progress bar */}
                  {!isFailed ? (
                    <div className="grid grid-cols-6 gap-1">
                      {PIPELINE_STEPS.map((step, idx) => (
                        <div
                          key={step.key}
                          title={step.label}
                          className={`h-1.5 rounded-full transition-all ${
                            idx < currentIdx || isComplete
                              ? "bg-emerald-600"
                              : idx === currentIdx
                              ? "bg-sky-600 animate-pulse"
                              : "bg-slate-200"
                          }`}
                        />
                      ))}
                    </div>
                  ) : null}

                  <p className="text-xs text-slate-700">{job.status_detail}</p>

                  {job.error_message ? (
                    <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-2">
                      {job.error_message}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {job.bout_id ? (
                      <button
                        type="button"
                        onClick={() => onOpenBout(job.bout_id!)}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                      >
                        Open Bout
                      </button>
                    ) : null}
                    {isComplete && job.opponent_id ? (
                      <button
                        type="button"
                        onClick={() => onOpenOpponent(job.opponent_id!)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        Scouting Card
                      </button>
                    ) : null}
                    {!isComplete && !isFailed ? (
                      <button
                        type="button"
                        onClick={() => void handleCancelJob(job.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        <XCircle className="w-3.5 h-3.5" /> Cancel
                      </button>
                    ) : null}
                    {isFailed && (job.can_retry || job.bout_id) ? (
                      <button
                        type="button"
                        onClick={() => void handleRetry(job.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                      >
                        <RefreshCw className="w-3 h-3" />
                        {job.bout_id ? "Retry Dossier" : "Retry Analysis"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleDeleteJob(job.id)}
                      title="Delete request"
                      aria-label="Delete request"
                      className="ml-auto inline-flex items-center gap-1 text-xs text-slate-400 hover:text-rose-600 px-2 py-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
