import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  X,
  XCircle,
} from "lucide-react";
import {
  cancelJob,
  createOpponent,
  createPickerSession,
  deleteJob,
  listBouts,
  pollPickerSession,
  retryJob,
} from "../api";
import {
  buildDeProgressionString,
  normalizeScoreProgression,
  validateDePeriodProgressions,
  validateDePeriodScores,
  validatePoolScore,
  validateScoreProgression,
} from "../scoreValidation";
import {
  buildFencerOptions,
  parseOpponentName,
  sortOpponentsByLastName,
  type AnalysisJob,
  type BoutMetadataPayload,
  type BoutSummary,
  type Fencer,
  type JobStatus,
  type OpponentSummary,
  type PickerSessionResponse,
} from "../types";

interface SubmitQueueTabProps {
  fencers: Fencer[];
  opponents: OpponentSummary[];
  jobs: AnalysisJob[];
  onRefreshFencers: () => Promise<void>;
  onRefreshOpponents: () => Promise<void>;
  onRefreshJobs: () => Promise<void>;
  onOpenBout: (boutId: string) => void;
  onOpenOpponent: (opponentId: number, fencerName?: string) => void;
}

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

const PIPELINE_STEPS: { key: JobStatus; label: string }[] = [
  { key: "downloading", label: "Downloading" },
  { key: "downloaded", label: "Downloaded (Queued)" },
  { key: "compressing", label: "Compressing" },
  { key: "analyzing", label: "Analyzing" },
  { key: "updating_dossier", label: "Updating Report" },
  { key: "complete", label: "Complete" },
];

function getStepIndex(status: JobStatus): number {
  const idx = PIPELINE_STEPS.findIndex((s) => s.key === status);
  return idx >= 0 ? idx : 0;
}

function getTodayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function GooglePhotosPinwheel({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      {/* Left yellow petal */}
      <path fill="#FBBC04" d="M6.5 12a5.5 5.5 0 0 1 5.5-5.5V12H6.5Z" />
      <path fill="#FBBC04" d="M6.5 12H12v.01H6.5V12Z" />
      <path fill="#FBBC04" d="M1 12a5.5 5.5 0 0 1 5.5-5.5H12V12H1Z" />
      {/* Top red petal */}
      <path fill="#EA4335" d="M12 1a5.5 5.5 0 0 1 5.5 5.5V12H12V1Z" />
      {/* Right blue petal */}
      <path fill="#4285F4" d="M23 12a5.5 5.5 0 0 1-5.5 5.5H12V12h11Z" />
      {/* Bottom green petal */}
      <path fill="#34A853" d="M12 23a5.5 5.5 0 0 1-5.5-5.5V12H12v11Z" />
    </svg>
  );
}

export function SubmitQueueTab({
  fencers,
  opponents,
  jobs,
  onRefreshOpponents,
  onRefreshJobs,
  onOpenBout,
  onOpenOpponent,
}: SubmitQueueTabProps) {
  const fencerOptions = useMemo(() => buildFencerOptions(fencers), [fencers]);

  const [fencerName, setFencerName] = useState<string>(() => {
    try {
      const saved = window.sessionStorage.getItem("kf_fencer_submit");
      if (saved && fencerOptions.some((f) => f.value === saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return fencerOptions[0]?.value ?? "Natalie Kim";
  });

  useEffect(() => {
    if (fencerOptions.length > 0 && !fencerOptions.some((f) => f.value === fencerName)) {
      setFencerName(fencerOptions[0].value);
    }
  }, [fencerOptions, fencerName]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem("kf_fencer_submit", fencerName);
    } catch {
      // ignore storage errors
    }
  }, [fencerName]);
  const [selectedOpponentId, setSelectedOpponentId] = useState<string>("");
  const [tournamentName, setTournamentName] = useState<string>("");
  const [savedRecentTournaments, setSavedRecentTournaments] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem("kimfencing_recent_tournaments");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
    } catch {
      return [];
    }
  });
  const [boutTournaments, setBoutTournaments] = useState<string[]>([]);
  const [eventType, setEventType] = useState<(typeof EVENT_TYPES)[number]>("Y14");
  const [round, setRound] = useState<(typeof ROUNDS)[number]>("Pool");
  const [boutDate, setBoutDate] = useState<string>(getTodayIso());

  const extractTournamentName = (raw?: string | null): string => {
    if (!raw) return "";
    const base = raw.split("·")[0]?.split(/\s+[-–—]\s+/)[0] ?? "";
    return base.replace(/\s+/g, " ").trim();
  };

  const normalizeTournamentKey = (name: string): string =>
    extractTournamentName(name).toLowerCase();

  useEffect(() => {
    let active = true;
    listBouts({})
      .then((bouts) => {
        if (!active) return;
        const names = bouts
          .map((b) => extractTournamentName(b.tournament_event))
          .filter(Boolean);
        setBoutTournaments(names);
      })
      .catch(() => {
        // Non-critical convenience list
      });
    return () => {
      active = false;
    };
  }, [jobs.length]);

  const [tournamentDropdownOpen, setTournamentDropdownOpen] = useState(false);
  const tournamentComboRef = useRef<HTMLDivElement | null>(null);

  const allTournaments = useMemo(() => {
    const jobNames = jobs
      .map((j) => extractTournamentName(j.metadata?.tournament_event))
      .filter(Boolean);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const rawName of [...savedRecentTournaments, ...jobNames, ...boutTournaments]) {
      const cleaned = extractTournamentName(rawName);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(cleaned);
      }
    }
    return result;
  }, [savedRecentTournaments, jobs, boutTournaments]);

  const trimmedTournamentName = tournamentName.trim();
  const filteredTournaments = useMemo(() => {
    const q = trimmedTournamentName.toLowerCase();
    if (!q) return allTournaments;
    return allTournaments.filter((t) => t.toLowerCase().includes(q));
  }, [allTournaments, trimmedTournamentName]);

  const hasExactTournamentMatch = useMemo(() => {
    if (!trimmedTournamentName) return false;
    const target = trimmedTournamentName.toLowerCase();
    return allTournaments.some((t) => t.toLowerCase() === target);
  }, [allTournaments, trimmedTournamentName]);

  const showNewTournamentPrompt =
    trimmedTournamentName.length > 0 && !hasExactTournamentMatch;

  const rememberTournament = (name: string) => {
    const cleaned = extractTournamentName(name);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    setSavedRecentTournaments((prev) => {
      const next = [cleaned, ...prev.filter((t) => normalizeTournamentKey(t) !== key)].slice(0, 25);
      try {
        window.localStorage.setItem("kimfencing_recent_tournaments", JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  function handleAddTournament() {
    const cleaned = extractTournamentName(tournamentName);
    if (!cleaned) return;
    rememberTournament(cleaned);
    setTournamentName(cleaned);
    setTournamentDropdownOpen(false);
    setErrorMsg(null);
  }

  // Optional score fields (Fencer's score first)
  const [poolScore, setPoolScore] = useState<string>("");
  const [p1Score, setP1Score] = useState<string>("");
  const [p2Score, setP2Score] = useState<string>("");
  const [p3Score, setP3Score] = useState<string>("");
  const [prioScore, setPrioScore] = useState<string>("");
  const [poolProgression, setPoolProgression] = useState<string>("");
  const [p1Progression, setP1Progression] = useState<string>("");
  const [p2Progression, setP2Progression] = useState<string>("");
  const [p3Progression, setP3Progression] = useState<string>("");
  const [prioProgression, setPrioProgression] = useState<string>("");
  const [boutNotes, setBoutNotes] = useState<string>("");

  // Searchable Opponent combobox + inline new-opponent prompt
  const [opponentSearch, setOpponentSearch] = useState("");
  const [opponentDropdownOpen, setOpponentDropdownOpen] = useState(false);
  const [newOppHand, setNewOppHand] = useState<"Right" | "Left">("Right");
  const [savingOpponent, setSavingOpponent] = useState(false);
  const opponentComboRef = useRef<HTMLDivElement | null>(null);

  const [activePicker, setActivePicker] = useState<PickerSessionResponse | null>(null);
  const [pickerStatusText, setPickerStatusText] = useState<string | null>(null);
  const [queuedNotice, setQueuedNotice] = useState<{ jobId: string; opponent: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        opponentComboRef.current &&
        !opponentComboRef.current.contains(event.target as Node)
      ) {
        setOpponentDropdownOpen(false);
      }
      if (
        tournamentComboRef.current &&
        !tournamentComboRef.current.contains(event.target as Node)
      ) {
        setTournamentDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const selectedOpponent = useMemo(() => {
    if (!selectedOpponentId) return null;
    return opponents.find((o) => String(o.id) === selectedOpponentId) ?? null;
  }, [opponents, selectedOpponentId]);

  const sortedOpponents = useMemo(() => sortOpponentsByLastName(opponents), [opponents]);

  const filteredOpponents = useMemo(() => {
    const q = opponentSearch.trim().toLowerCase();
    if (!q) return sortedOpponents;
    return sortedOpponents.filter((opp) => {
      const display = parseOpponentName(opp.name).display.toLowerCase();
      return opp.name.toLowerCase().includes(q) || display.includes(q);
    });
  }, [sortedOpponents, opponentSearch]);

  const trimmedOpponentSearch = opponentSearch.trim();
  const hasExactOpponentMatch = useMemo(() => {
    if (!trimmedOpponentSearch) return false;
    const target = trimmedOpponentSearch.toLowerCase();
    return opponents.some((opp) => opp.name.trim().toLowerCase() === target);
  }, [opponents, trimmedOpponentSearch]);

  const showNewOpponentPrompt = Boolean(
    trimmedOpponentSearch && !selectedOpponent && !hasExactOpponentMatch
  );

  const isDeRound = round !== "Pool";

  function buildFinalScoreString(): string {
    if (!isDeRound) {
      return poolScore.trim();
    }
    const periods: { label: string; value: string }[] = [
      { label: "P1", value: p1Score.trim() },
      { label: "P2", value: p2Score.trim() },
      { label: "P3", value: p3Score.trim() },
      { label: "PRIO", value: prioScore.trim() },
    ].filter((p) => p.value.length > 0);
    if (periods.length === 0) return "";
    const finalVal = periods[periods.length - 1].value;
    if (periods.length === 1) return `${finalVal} (${periods[0].label})`;
    return `${finalVal}; ${periods.map((p) => `${p.label} ${p.value}`).join(", ")}`;
  }

  const [scoreSubmitAttempted, setScoreSubmitAttempted] = useState(false);

  const poolScoreError = useMemo(
    () => (isDeRound ? null : validatePoolScore(poolScore)),
    [isDeRound, poolScore]
  );

  const deScoreErrors = useMemo(
    () =>
      isDeRound
        ? validateDePeriodScores(p1Score, p2Score, p3Score, eventType, scoreSubmitAttempted, prioScore)
        : { p1: null, p2: null, p3: null, prio: null, summary: null },
    [isDeRound, p1Score, p2Score, p3Score, prioScore, eventType, scoreSubmitAttempted]
  );

  const poolProgressionError = useMemo(
    () =>
      isDeRound
        ? null
        : validateScoreProgression(poolProgression, "Pool", eventType, poolScore),
    [isDeRound, poolProgression, eventType, poolScore]
  );

  const deProgressionErrors = useMemo(
    () =>
      isDeRound
        ? validateDePeriodProgressions(
            [
              { score: p1Score, progression: p1Progression },
              { score: p2Score, progression: p2Progression },
              { score: p3Score, progression: p3Progression },
              { score: prioScore, progression: prioProgression },
            ],
            eventType
          )
        : { p1: null, p2: null, p3: null, prio: null, summary: null },
    [
      isDeRound,
      p1Score,
      p2Score,
      p3Score,
      prioScore,
      p1Progression,
      p2Progression,
      p3Progression,
      prioProgression,
      eventType,
    ]
  );

  const hasScoreError = isDeRound
    ? Boolean(deScoreErrors.summary || deProgressionErrors.summary)
    : Boolean(poolScoreError || poolProgressionError);

  function validateForm(): BoutMetadataPayload | null {
    setScoreSubmitAttempted(true);
    if (!fencerName.trim()) {
      setErrorMsg("Please choose a fencer.");
      return null;
    }
    if (!selectedOpponent) {
      setErrorMsg("Please select an opponent (or add a new opponent).");
      return null;
    }
    if (!tournamentName.trim()) {
      setErrorMsg("Please enter the tournament name (e.g., Dec SYC).");
      return null;
    }
    if (isDeRound) {
      const checkedScores = validateDePeriodScores(
        p1Score,
        p2Score,
        p3Score,
        eventType,
        true,
        prioScore
      );
      const checkedProgs = validateDePeriodProgressions(
        [
          { score: p1Score, progression: p1Progression },
          { score: p2Score, progression: p2Progression },
          { score: p3Score, progression: p3Progression },
          { score: prioScore, progression: prioProgression },
        ],
        eventType
      );
      if (checkedScores.summary || checkedProgs.summary) {
        setErrorMsg("Please fix the highlighted score error(s) before submitting.");
        return null;
      }
    } else {
      const checkedPool = validatePoolScore(poolScore);
      const checkedPoolProg = validateScoreProgression(
        poolProgression,
        "Pool",
        eventType,
        poolScore
      );
      if (checkedPool || checkedPoolProg) {
        setErrorMsg("Please fix the highlighted score error(s) before submitting.");
        return null;
      }
    }

    const builtFinal = buildFinalScoreString();
    const normalizedProgression = isDeRound
      ? buildDeProgressionString(p1Progression, p2Progression, p3Progression, prioProgression)
      : poolProgression.trim()
      ? normalizeScoreProgression(poolProgression)
      : "";
    const lastProgToken = normalizedProgression
      ? normalizedProgression
          .split(/[|,]+/)
          .map((s) => s.replace(/^(?:P[123]|PRIO):\s*/i, "").trim())
          .filter(Boolean)
          .pop() || ""
      : "";
    const inferredFinal = builtFinal || lastProgToken;
    setErrorMsg(null);
    rememberTournament(tournamentName);
    return {
      fencer_name: fencerName.trim(),
      opponent_name: selectedOpponent.name,
      opponent_handedness: selectedOpponent.handedness,
      fencer_side: "Auto",
      visual_identifier: "",
      tournament_event: `${tournamentName.trim()} · ${eventType} · ${round}`,
      final_score: inferredFinal,
      score_progression: normalizedProgression,
      bout_notes: boutNotes.trim() || undefined,
      bout_date: boutDate || getTodayIso(),
    };
  }

  const [duplicateConfirm, setDuplicateConfirm] = useState<{
    payload: BoutMetadataPayload;
    existingBout: BoutSummary;
  } | null>(null);

  async function launchPickerWithPayload(payload: BoutMetadataPayload) {
    setSubmitting(true);
    setQueuedNotice(null);
    try {
      const session = await createPickerSession(payload);
      setActivePicker(session);
      setPickerStatusText("Google Photos opened in a new tab. Waiting for your selection...");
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

  async function handleStartPicker() {
    const payload = validateForm();
    if (!payload) return;
    setSubmitting(true);
    setQueuedNotice(null);
    try {
      const existing = await listBouts({
        fencer: payload.fencer_name,
        opponent: payload.opponent_name,
      });
      const norm = (s?: string | null) => (s ?? "").trim().toLowerCase();
      const matched = existing.find(
        (b) =>
          norm(b.fencer_name) === norm(payload.fencer_name) &&
          norm(b.opponent_name) === norm(payload.opponent_name) &&
          norm(b.tournament_event) === norm(payload.tournament_event) &&
          norm(b.bout_date) === norm(payload.bout_date)
      );
      if (matched) {
        setDuplicateConfirm({ payload, existingBout: matched });
        setSubmitting(false);
        return;
      }
    } catch {
      // If duplicate check fails transiently, allow proceeding normally
    }
    await launchPickerWithPayload(payload);
  }

  async function handleAddOpponent() {
    const clean = opponentSearch.trim();
    if (!clean) return;
    setSavingOpponent(true);
    try {
      const created = await createOpponent({
        name: clean,
        handedness: newOppHand,
      });
      await onRefreshOpponents();
      setSelectedOpponentId(String(created.id));
      setOpponentSearch(created.name);
      setNewOppHand("Right");
      setOpponentDropdownOpen(false);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to add opponent.");
    } finally {
      setSavingOpponent(false);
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

  const [clearingCompleted, setClearingCompleted] = useState(false);

  async function handleClearCompleted() {
    const clearable = jobs.filter(
      (j) => j.status === "complete" || j.status === "failed"
    );
    if (clearable.length === 0) return;
    setClearingCompleted(true);
    try {
      await Promise.all(clearable.map((j) => deleteJob(j.id)));
      await onRefreshJobs();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not clear completed jobs.");
    } finally {
      setClearingCompleted(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Bout Details */}
      <section className="lg:col-span-7 bg-white border border-strip-hairline rounded-2xl p-5 sm:p-6 shadow-sm">
        <h2 className="text-lg font-bold tracking-tight text-slate-900 mb-5">
          Bout Details
        </h2>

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
              Bout vs. {queuedNotice.opponent} queued!
            </div>
            <p className="text-xs text-emerald-800 mt-1">
              Downloading clips in the background — you can safely close your browser.
            </p>
          </div>
        ) : null}

        <div className="space-y-4">
          {/* Fencer Toggle */}
          <div>
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
              Fencer
            </span>
            <div
              role="radiogroup"
              aria-label="Select fencer"
              className="grid grid-flow-col auto-cols-fr gap-1.5 p-1 rounded-xl border border-slate-200 bg-slate-100"
            >
              {fencerOptions.map((f) => {
                const active = fencerName === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setFencerName(f.value)}
                    className={`min-h-[38px] rounded-lg text-sm font-semibold transition ${
                      active
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Searchable Opponent Field + Inline New-Opponent Prompt */}
          <div ref={opponentComboRef} className="relative">
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="opponent-search-input" className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Opponent
              </label>
              {selectedOpponent ? (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono font-semibold text-slate-500">
                    {selectedOpponent.handedness === "Left" ? "L" : "R"}
                  </span>
                  {selectedOpponent.bouts_count > 0 ? (
                    <button
                      type="button"
                      onClick={() => onOpenOpponent(selectedOpponent.id, fencerName)}
                      className="text-xs font-mono font-semibold text-sky-700 hover:underline"
                    >
                      H2H {selectedOpponent.record_label} · View Report
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="opponent-search-input"
                type="text"
                autoComplete="off"
                value={opponentSearch}
                onFocus={() => setOpponentDropdownOpen(true)}
                onChange={(e) => {
                  const val = e.target.value;
                  setOpponentSearch(val);
                  setOpponentDropdownOpen(true);
                  const exact = opponents.find(
                    (o) => o.name.trim().toLowerCase() === val.trim().toLowerCase()
                  );
                  setSelectedOpponentId(exact ? String(exact.id) : "");
                }}
                placeholder="Search existing or type new opponent name..."
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-10 pr-9 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
              {opponentSearch ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpponentSearch("");
                    setSelectedOpponentId("");
                    setOpponentDropdownOpen(true);
                  }}
                  aria-label="Clear opponent"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>

            {opponentDropdownOpen && filteredOpponents.length > 0 ? (
              <ul
                role="listbox"
                aria-label="Matching opponents"
                className="absolute z-20 mt-1.5 w-full max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
              >
                {filteredOpponents.map((opp) => {
                  const isSelected = String(opp.id) === selectedOpponentId;
                  return (
                    <li key={opp.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedOpponentId(String(opp.id));
                          setOpponentSearch(opp.name);
                          setOpponentDropdownOpen(false);
                          setErrorMsg(null);
                        }}
                        className={`w-full px-3.5 py-2 text-left text-sm flex items-center justify-between gap-2 transition ${
                          isSelected
                            ? "bg-sky-50 text-sky-900 font-semibold"
                            : "text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        <span>{parseOpponentName(opp.name).display}</span>
                        <span className="font-mono text-xs text-slate-500">
                          {opp.handedness === "Left" ? "L" : "R"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}

            {showNewOpponentPrompt ? (
              <div className="mt-2.5 p-3 rounded-xl bg-sky-50/70 border border-sky-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <p className="text-xs text-slate-700">
                  Add <span className="font-semibold text-slate-900">&ldquo;{trimmedOpponentSearch}&rdquo;</span> as a new opponent?
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div
                    role="radiogroup"
                    aria-label="New opponent handedness"
                    className="inline-flex items-center gap-1.5"
                  >
                    {(
                      [
                        { value: "Right", label: "R" },
                        { value: "Left", label: "L" },
                      ] as const
                    ).map((opt) => {
                      const checked = newOppHand === opt.value;
                      return (
                        <label
                          key={opt.value}
                          className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition select-none ${
                            checked
                              ? "border-slate-900 bg-white text-slate-900 shadow-xs"
                              : "border-slate-300 bg-white/70 text-slate-600 hover:bg-white"
                          }`}
                        >
                          <input
                            type="radio"
                            name="new-opponent-hand"
                            value={opt.value}
                            checked={checked}
                            onChange={() => setNewOppHand(opt.value)}
                            className="accent-slate-900 w-3.5 h-3.5"
                          />
                          <span>{opt.label}</span>
                        </label>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    disabled={savingOpponent}
                    onClick={() => void handleAddOpponent()}
                    className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {savingOpponent ? "Adding..." : "Add Opponent"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Bout Date */}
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

          {/* Tournament Name, Event Type, and Round in One Row */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div ref={tournamentComboRef} className="sm:col-span-6 relative">
                <label htmlFor="tournament-input" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                  Tournament Name
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="tournament-input"
                    type="text"
                    autoComplete="off"
                    value={tournamentName}
                    onFocus={() => setTournamentDropdownOpen(true)}
                    onChange={(e) => {
                      setTournamentName(e.target.value);
                      setTournamentDropdownOpen(true);
                    }}
                    placeholder="Search existing or type new tournament..."
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-10 pr-9 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600"
                  />
                  {tournamentName ? (
                    <button
                      type="button"
                      onClick={() => {
                        setTournamentName("");
                        setTournamentDropdownOpen(true);
                      }}
                      aria-label="Clear tournament"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                </div>

                {tournamentDropdownOpen && filteredTournaments.length > 0 ? (
                  <ul
                    role="listbox"
                    aria-label="Matching tournaments"
                    className="absolute z-20 mt-1.5 w-full max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
                  >
                    {filteredTournaments.map((t) => {
                      const isSelected = trimmedTournamentName.toLowerCase() === t.toLowerCase();
                      return (
                        <li key={t}>
                          <button
                            type="button"
                            onClick={() => {
                              setTournamentName(t);
                              setTournamentDropdownOpen(false);
                              setErrorMsg(null);
                            }}
                            className={`w-full px-3.5 py-2 text-left text-sm transition ${
                              isSelected
                                ? "bg-sky-50 text-sky-900 font-semibold"
                                : "text-slate-800 hover:bg-slate-50"
                            }`}
                          >
                            {t}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="event-type-select" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                  Event Type
                </label>
                <select
                  id="event-type-select"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value as (typeof EVENT_TYPES)[number])}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                >
                  {EVENT_TYPES.map((ev) => (
                    <option key={ev} value={ev}>
                      {ev}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="round-select" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                  Round
                </label>
                <select
                  id="round-select"
                  value={round}
                  onChange={(e) => setRound(e.target.value as (typeof ROUNDS)[number])}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600"
                >
                  {ROUNDS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {showNewTournamentPrompt ? (
              <div className="p-3 rounded-xl bg-sky-50/70 border border-sky-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <p className="text-xs text-slate-700">
                  Add <span className="font-semibold text-slate-900">&ldquo;{trimmedTournamentName}&rdquo;</span> as a new tournament?
                </p>
                <button
                  type="button"
                  onClick={handleAddTournament}
                  className="min-h-[36px] inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Tournament
                </button>
              </div>
            ) : null}
          </div>

          {/* Optional Score(s) + Score Progression: 3 Period rows for DE, 1 row for Pools */}
          {isDeRound ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Period Scores &amp; Progression <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <span className="text-[11px] text-slate-500">
                  Enter <span className="font-semibold text-slate-700">{fencerName}</span>&apos;s score first
                </span>
              </div>

              <div className="grid grid-cols-12 gap-2.5 text-[11px] font-medium text-slate-500 px-0.5">
                <div className="col-span-4 sm:col-span-3">End Score</div>
                <div className="col-span-8 sm:col-span-9">Score Progression</div>
              </div>

              {(
                [
                  {
                    id: "p1",
                    badge: "P1",
                    isPrio: false,
                    score: p1Score,
                    setScore: setP1Score,
                    scoreErr: deScoreErrors.p1,
                    scorePlaceholder: "e.g., 5-3",
                    prog: p1Progression,
                    setProg: setP1Progression,
                    progErr: deProgressionErrors.p1,
                    progPlaceholder: "e.g., 0-1, 1-1, 2-1, 2-2, ...",
                  },
                  {
                    id: "p2",
                    badge: "P2",
                    isPrio: false,
                    score: p2Score,
                    setScore: setP2Score,
                    scoreErr: deScoreErrors.p2,
                    scorePlaceholder: "e.g., 10-6",
                    prog: p2Progression,
                    setProg: setP2Progression,
                    progErr: deProgressionErrors.p2,
                    progPlaceholder: "Continue running score from P1...",
                  },
                  {
                    id: "p3",
                    badge: "P3",
                    isPrio: false,
                    score: p3Score,
                    setScore: setP3Score,
                    scoreErr: deScoreErrors.p3,
                    scorePlaceholder: eventType === "Y10" ? "e.g., 10-6" : "e.g., 15-9",
                    prog: p3Progression,
                    setProg: setP3Progression,
                    progErr: deProgressionErrors.p3,
                    progPlaceholder: "Continue running score from P2...",
                  },
                  {
                    id: "prio",
                    badge: "PRIO",
                    isPrio: true,
                    score: prioScore,
                    setScore: setPrioScore,
                    scoreErr: deScoreErrors.prio,
                    scorePlaceholder: "e.g., 13-12",
                    prog: prioProgression,
                    setProg: setPrioProgression,
                    progErr: deProgressionErrors.prio,
                    progPlaceholder: "Sudden-death priority touch (if any)...",
                  },
                ] as const
              ).map((row) => (
                <div key={row.id} className="grid grid-cols-12 gap-2.5 items-start">
                  <div className="col-span-4 sm:col-span-3">
                    <div className="relative">
                      <span
                        className={`pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold tracking-tight ${
                          row.isPrio ? "text-amber-600" : "text-slate-400"
                        }`}
                      >
                        {row.badge}
                      </span>
                      <input
                        id={`${row.id}-score-input`}
                        type="text"
                        value={row.score}
                        onChange={(e) => {
                          row.setScore(e.target.value);
                          setScoreSubmitAttempted(false);
                        }}
                        placeholder={row.scorePlaceholder}
                        aria-label={row.isPrio ? "Priority round end score" : `Period ${row.badge.slice(1)} end score`}
                        aria-invalid={Boolean(row.scoreErr)}
                        className={`w-full min-h-[42px] rounded-xl border bg-white ${
                          row.isPrio ? "pl-11" : "pl-8"
                        } pr-2.5 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                          row.scoreErr
                            ? "border-rose-400 focus:ring-rose-500"
                            : "border-slate-300 focus:ring-sky-600"
                        }`}
                      />
                    </div>
                    {row.scoreErr ? (
                      <p className="mt-1 text-[11px] font-medium text-rose-600 leading-snug">
                        {row.scoreErr}
                      </p>
                    ) : null}
                  </div>
                  <div className="col-span-8 sm:col-span-9">
                    <input
                      id={`${row.id}-progression-input`}
                      type="text"
                      value={row.prog}
                      onChange={(e) => {
                        row.setProg(e.target.value);
                        setScoreSubmitAttempted(false);
                      }}
                      placeholder={row.progPlaceholder}
                      aria-label={`Period ${row.badge.slice(1)} score progression`}
                      aria-invalid={Boolean(row.progErr)}
                      className={`w-full min-h-[42px] rounded-xl border bg-white px-3 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                        row.progErr
                          ? "border-rose-400 focus:ring-rose-500"
                          : "border-slate-300 focus:ring-sky-600"
                      }`}
                    />
                    {row.progErr ? (
                      <p className="mt-1 text-[11px] font-medium text-rose-600 leading-snug">
                        {row.progErr}
                      </p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Score &amp; Progression <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <span className="text-[11px] text-slate-500">
                  Enter <span className="font-semibold text-slate-700">{fencerName}</span>&apos;s score first
                </span>
              </div>

              <div className="grid grid-cols-12 gap-2.5 items-start">
                <div className="col-span-4 sm:col-span-3">
                  <label htmlFor="pool-score-input" className="block text-[11px] font-medium text-slate-500 mb-1">
                    Final Score
                  </label>
                  <input
                    id="pool-score-input"
                    type="text"
                    value={poolScore}
                    onChange={(e) => {
                      setPoolScore(e.target.value);
                      setScoreSubmitAttempted(false);
                    }}
                    placeholder="e.g., 5-3"
                    aria-invalid={Boolean(poolScoreError)}
                    className={`w-full min-h-[42px] rounded-xl border bg-white px-3 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                      poolScoreError
                        ? "border-rose-400 focus:ring-rose-500"
                        : "border-slate-300 focus:ring-sky-600"
                    }`}
                  />
                  {poolScoreError ? (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 leading-snug">
                      {poolScoreError}
                    </p>
                  ) : null}
                </div>
                <div className="col-span-8 sm:col-span-9">
                  <label
                    htmlFor="pool-progression-input"
                    className="block text-[11px] font-medium text-slate-500 mb-1"
                  >
                    Score Progression
                  </label>
                  <input
                    id="pool-progression-input"
                    type="text"
                    value={poolProgression}
                    onChange={(e) => {
                      setPoolProgression(e.target.value);
                      setScoreSubmitAttempted(false);
                    }}
                    placeholder="e.g., 0-1, 0-2, 0-3, 1-3, 1-4, 1-5"
                    aria-invalid={Boolean(poolProgressionError)}
                    className={`w-full min-h-[42px] rounded-xl border bg-white px-3 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                      poolProgressionError
                        ? "border-rose-400 focus:ring-rose-500"
                        : "border-slate-300 focus:ring-sky-600"
                    }`}
                  />
                  {poolProgressionError ? (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 leading-snug">
                      {poolProgressionError}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          )}

          {/* Optional Bout Notes (cards, annulled touches, camera gaps) */}
          <div className="pt-1">
            <label
              htmlFor="bout-notes-input"
              className="block text-[11px] font-medium text-slate-500 mb-1"
            >
              Bout Notes <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              id="bout-notes-input"
              rows={2}
              maxLength={600}
              value={boutNotes}
              onChange={(e) => setBoutNotes(e.target.value)}
              placeholder="e.g., 0:05 yellow card (no point awarded), P2 red card point, or camera gap at 4-3"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600 resize-y"
            />
          </div>

          {/* Primary Google Photos Picker Action (Blue button with Google Photos Pinwheel) */}
          <div className="pt-2 space-y-3">
            <button
              type="button"
              disabled={submitting || Boolean(activePicker) || hasScoreError}
              onClick={() => void handleStartPicker()}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2.5 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 active:scale-[0.99] disabled:opacity-60 transition"
            >
              {submitting || activePicker ? (
                <Loader2 className="w-4 h-4 animate-spin text-white" />
              ) : (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-white shadow-xs shrink-0">
                  <GooglePhotosPinwheel className="w-4 h-4" />
                </span>
              )}
              {activePicker
                ? "Waiting for Google Photos Selection..."
                : "Select from Google Photos"}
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
          </div>
        </div>
      </section>

      {/* Right: Video Analysis Queue (no subtitle) */}
      <section className="lg:col-span-5 bg-white border border-strip-hairline rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col">
        <div className="flex items-center justify-between gap-2 mb-4 shrink-0">
          <h2 className="text-lg font-bold tracking-tight text-slate-900">
            Video Analysis Queue
          </h2>
          {jobs.some((j) => j.status === "complete" || j.status === "failed") ? (
            <button
              type="button"
              disabled={clearingCompleted}
              onClick={() => void handleClearCompleted()}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 transition"
            >
              {clearingCompleted ? "Clearing..." : "Clear Completed"}
            </button>
          ) : null}
        </div>

        {jobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-10 px-4 text-center text-sm text-slate-500">
            No queued or completed videos yet.
          </div>
        ) : (
          <div className="space-y-3 lg:max-h-[680px] lg:overflow-y-auto lg:pr-1">
            {jobs.map((job) => {
              const isFailed = job.status === "failed";
              const isComplete = job.status === "complete";
              const currentIdx = getStepIndex(job.status);
              const hasActions = Boolean(
                job.bout_id ||
                  (isComplete && job.opponent_id) ||
                  (!isComplete && !isFailed) ||
                  (isFailed && (job.can_retry || job.bout_id))
              );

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
                      {job.status === "updating_dossier"
                        ? "updating report"
                        : job.status.replace("_", " ")}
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

                  {hasActions ? (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {job.bout_id ? (
                        <button
                          type="button"
                          onClick={() => onOpenBout(job.bout_id!)}
                          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                        >
                          Bout Report
                        </button>
                      ) : null}
                      {isComplete && job.opponent_id ? (
                        <button
                          type="button"
                          onClick={() => onOpenOpponent(job.opponent_id!, job.metadata.fencer_name)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                        >
                          Scouting Report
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
                          {job.bout_id ? "Retry Report" : "Retry Analysis"}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {duplicateConfirm ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
          onClick={() => setDuplicateConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-slate-900">
                Existing Bout Report Found
              </h3>
              <p className="text-sm text-slate-600">
                A bout report already exists for{" "}
                <span className="font-semibold text-slate-900">
                  {duplicateConfirm.existingBout.fencer_name} vs.{" "}
                  {duplicateConfirm.existingBout.opponent_name}
                </span>{" "}
                ({duplicateConfirm.existingBout.tournament_event} ·{" "}
                <span className="font-mono">{duplicateConfirm.existingBout.bout_date}</span>
                {duplicateConfirm.existingBout.final_score
                  ? ` · ${duplicateConfirm.existingBout.final_score.split(";")[0].trim()}`
                  : ""}
                ).
              </p>
              <p className="text-xs text-slate-500">
                Choosing <strong>Overwrite Existing</strong> replaces the old bout card and refreshes the Scouting Report once the new video finishes analyzing (if the new job fails or is canceled, the existing bout stays intact).
              </p>
            </div>
            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDuplicateConfirm(null)}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const payload = duplicateConfirm.payload;
                  setDuplicateConfirm(null);
                  void launchPickerWithPayload(payload);
                }}
                className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Keep Both
              </button>
              <button
                type="button"
                onClick={() => {
                  const payload: BoutMetadataPayload = {
                    ...duplicateConfirm.payload,
                    replace_bout_id: duplicateConfirm.existingBout.id,
                  };
                  setDuplicateConfirm(null);
                  void launchPickerWithPayload(payload);
                }}
                className="rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Overwrite Existing
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
