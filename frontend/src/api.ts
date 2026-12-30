import type {
  AnalysisJob,
  AnalysisSettings,
  AuthUser,
  BoutDetail,
  BoutMetadataPayload,
  BoutSummary,
  DashboardMetrics,
  Fencer,
  FencerNote,
  OpponentScoutingCard,
  OpponentSummary,
  PickerPollResponse,
  PickerSessionResponse,
  PublicAppConfig,
  TouchRecord,
  UsageSummary,
} from "./types";

export class ApiError extends Error {
  status: number;
  code?: string;
  email?: string;
  reauthRequired?: boolean;

  constructor(
    status: number,
    message: string,
    code?: string,
    email?: string,
    reauthRequired?: boolean
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.email = email;
    this.reauthRequired = reauthRequired;
  }
}

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...options,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    let email: string | undefined;
    let reauthRequired: boolean | undefined;
    try {
      const payload = await res.json();
      if (typeof payload?.detail === "string") {
        message = payload.detail;
      } else if (payload?.detail && typeof payload.detail === "object") {
        message = payload.detail.message || message;
        code = payload.detail.code;
        email = payload.detail.email;
      }
      if (typeof payload?.reauth_required === "boolean") {
        reauthRequired = payload.reauth_required;
      }
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(res.status, message, code, email, reauthRequired);
  }
  return (await res.json()) as T;
}

export async function getAuthMe(): Promise<AuthUser> {
  return apiFetch<AuthUser>("/api/auth/me");
}

export async function logout(): Promise<void> {
  await apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
}

export async function listFencers(): Promise<Fencer[]> {
  const data = await apiFetch<{ fencers: Fencer[] }>("/api/fencers");
  return data.fencers;
}

export async function getPublicConfig(): Promise<PublicAppConfig> {
  return apiFetch<PublicAppConfig>("/api/config");
}

export async function createFencer(payload: {
  name: string;
  handedness: "Right" | "Left";
  weapon?: "Women's Foil" | "Men's Foil";
  club?: string;
  age_categories?: string;
  focus_areas?: string;
}): Promise<Fencer> {
  const data = await apiFetch<{ fencer: Fencer }>("/api/fencers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return data.fencer;
}

export async function listOpponents(query = ""): Promise<OpponentSummary[]> {
  const qs = query ? `?q=${encodeURIComponent(query)}` : "";
  const data = await apiFetch<{ opponents: OpponentSummary[] }>(`/api/opponents${qs}`);
  return data.opponents;
}

export async function createPickerSession(
  metadata: BoutMetadataPayload
): Promise<PickerSessionResponse> {
  return apiFetch<PickerSessionResponse>("/api/picker/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(metadata),
  });
}

export async function pollPickerSession(sessionId: string): Promise<PickerPollResponse> {
  return apiFetch<PickerPollResponse>(`/api/picker/sessions/${encodeURIComponent(sessionId)}`);
}

const UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB — safely below Cloud Run's 32 MiB HTTP limit

export async function uploadLocalBoutVideos(
  metadata: BoutMetadataPayload,
  files: File[],
  onProgress?: (pct: number, clipIndex: number, totalClips: number) => void
): Promise<{ jobId: string; job: AnalysisJob }> {
  const initRes = await apiFetch<{ jobId: string; job: AnalysisJob }>("/api/jobs/upload/init", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...metadata,
      files: files.map((f) => ({ name: f.name, size: f.size })),
    }),
  });

  const { jobId } = initRes;
  const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
  let uploadedBytes = 0;

  try {
    for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
      const file = files[fileIdx];
      const totalChunks = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK_BYTES));
      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        const start = chunkIdx * UPLOAD_CHUNK_BYTES;
        const end = Math.min(file.size, start + UPLOAD_CHUNK_BYTES);
        const blob = file.slice(start, end);
        const isLast = chunkIdx === totalChunks - 1;
        const url = `/api/jobs/upload/${encodeURIComponent(jobId)}/chunk?file_index=${fileIdx}&is_last=${isLast ? "true" : "false"}`;

        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const resp = await fetch(url, {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/octet-stream" },
              body: blob,
            });
            if (!resp.ok) {
              let msg = `Chunk upload failed (${resp.status})`;
              try {
                const body = await resp.json();
                if (body?.detail) msg = String(body.detail);
              } catch {
                // Ignore parse error
              }
              throw new ApiError(resp.status, msg);
            }
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (attempt === 0) {
              await new Promise((r) => window.setTimeout(r, 1000));
            }
          }
        }
        if (lastErr) {
          throw lastErr;
        }

        uploadedBytes += end - start;
        const pct = totalBytes > 0 ? Math.min(99, Math.round((uploadedBytes / totalBytes) * 100)) : 99;
        onProgress?.(pct, fileIdx + 1, files.length);
      }
    }

    const doneRes = await apiFetch<{ jobId: string; job: AnalysisJob }>(
      `/api/jobs/upload/${encodeURIComponent(jobId)}/complete`,
      { method: "POST" }
    );
    onProgress?.(100, files.length, files.length);
    return doneRes;
  } catch (err) {
    try {
      await fetch(`/api/jobs/upload/${encodeURIComponent(jobId)}/abort`, {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

export async function listJobs(): Promise<AnalysisJob[]> {
  const data = await apiFetch<{ jobs: AnalysisJob[] }>("/api/jobs");
  return data.jobs;
}

export async function retryJob(jobId: string): Promise<AnalysisJob> {
  const data = await apiFetch<{ job: AnalysisJob }>(
    `/api/jobs/${encodeURIComponent(jobId)}/retry`,
    { method: "POST" }
  );
  return data.job;
}

export async function cancelJob(jobId: string): Promise<AnalysisJob> {
  const data = await apiFetch<{ job: AnalysisJob }>(
    `/api/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST" }
  );
  return data.job;
}

export async function deleteJob(jobId: string): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
  });
}

export async function listBouts(filters: {
  fencer?: string;
  opponent?: string;
  date_from?: string;
  date_to?: string;
  needs_verification?: boolean;
}): Promise<BoutSummary[]> {
  const params = new URLSearchParams();
  if (filters.fencer && filters.fencer !== "all") params.set("fencer", filters.fencer);
  if (filters.opponent) params.set("opponent", filters.opponent);
  if (filters.date_from) params.set("date_from", filters.date_from);
  if (filters.date_to) params.set("date_to", filters.date_to);
  if (filters.needs_verification) params.set("needs_verification", "true");
  const qs = params.toString();
  const data = await apiFetch<{ bouts: BoutSummary[] }>(`/api/bouts${qs ? `?${qs}` : ""}`);
  return data.bouts;
}

export async function getBoutDetail(boutId: string): Promise<BoutDetail> {
  const data = await apiFetch<{ bout: BoutDetail }>(`/api/bouts/${encodeURIComponent(boutId)}`);
  return data.bout;
}

export async function deleteBout(boutId: string): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/bouts/${encodeURIComponent(boutId)}`, {
    method: "DELETE",
  });
}

export async function patchBoutMetadata(
  boutId: string,
  updates: {
    fencer_name?: string;
    opponent_name?: string;
    opponent_handedness?: "Right" | "Left";
    fencer_side?: "Auto" | "Left" | "Right";
    tournament_event?: string;
    final_score?: string;
    bout_date?: string;
  }
): Promise<BoutDetail> {
  const data = await apiFetch<{ bout: BoutDetail }>(
    `/api/bouts/${encodeURIComponent(boutId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    }
  );
  return data.bout;
}

export async function patchTouch(
  boutId: string,
  touchId: number,
  updates: Partial<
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
  >
): Promise<{ touch: TouchRecord; bout: BoutDetail }> {
  return apiFetch<{ touch: TouchRecord; bout: BoutDetail }>(
    `/api/bouts/${encodeURIComponent(boutId)}/touches/${touchId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    }
  );
}

export async function resynthesizeBoutDossier(
  boutId: string
): Promise<{ bout?: BoutDetail; scouting_card: OpponentScoutingCard }> {
  return apiFetch<{ bout?: BoutDetail; scouting_card: OpponentScoutingCard }>(
    `/api/bouts/${encodeURIComponent(boutId)}/resynthesize-dossier`,
    { method: "POST" }
  );
}

export async function getDashboardMetrics(
  fencer: string,
  timeframe: "recent" | "7d" | "30d" | "90d" | "season" | "all",
  opponentHandedness: "all" | "Right" | "Left" = "all",
  tournament?: string,
  boutType: "all" | "pool" | "de" = "all",
  boutOutcome: "all" | "wins" | "losses" = "all"
): Promise<DashboardMetrics> {
  const params = new URLSearchParams({ timeframe });
  if (fencer && fencer !== "all") params.set("fencer", fencer);
  if (opponentHandedness !== "all") params.set("opponent_handedness", opponentHandedness);
  if (tournament && tournament !== "all") params.set("tournament", tournament);
  if (boutType !== "all") params.set("bout_type", boutType);
  if (boutOutcome !== "all") params.set("bout_outcome", boutOutcome);
  return apiFetch<DashboardMetrics>(`/api/dashboard?${params.toString()}`);
}

export async function createOpponent(payload: {
  name: string;
  handedness: "Right" | "Left";
}): Promise<OpponentSummary> {
  const data = await apiFetch<{ opponent: OpponentSummary }>("/api/opponents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return data.opponent;
}

export async function listScoutingReports(
  fencer?: string,
  query?: string
): Promise<OpponentSummary[]> {
  const params = new URLSearchParams();
  if (fencer && fencer !== "all") params.set("fencer", fencer);
  if (query) params.set("q", query);
  const qs = params.toString();
  const data = await apiFetch<{ reports: OpponentSummary[] }>(
    `/api/scouting-reports${qs ? `?${qs}` : ""}`
  );
  return data.reports;
}

export async function getOpponentScoutingCard(
  opponentId: number,
  fencer?: string
): Promise<OpponentScoutingCard> {
  const qs = fencer && fencer !== "all" ? `?fencer=${encodeURIComponent(fencer)}` : "";
  return apiFetch<OpponentScoutingCard>(`/api/opponents/${opponentId}${qs}`);
}

export async function resynthesizeOpponentDossier(
  opponentId: number,
  fencer?: string
): Promise<OpponentScoutingCard | null> {
  const qs = fencer && fencer !== "all" ? `?fencer=${encodeURIComponent(fencer)}` : "";
  const data = await apiFetch<{ scouting_card: OpponentScoutingCard | null; deleted?: boolean }>(
    `/api/opponents/${opponentId}/resynthesize${qs}`,
    { method: "POST" }
  );
  return data.scouting_card ?? null;
}

export async function deleteOpponentDossier(
  opponentId: number,
  fencer?: string
): Promise<void> {
  const qs = fencer && fencer !== "all" ? `?fencer=${encodeURIComponent(fencer)}` : "";
  await apiFetch<{ ok: boolean }>(`/api/opponents/${opponentId}/dossier${qs}`, {
    method: "DELETE",
  });
}

export async function emailBoutReport(boutId: string): Promise<{ ok: boolean; sent_to: string }> {
  return apiFetch<{ ok: boolean; sent_to: string }>(
    `/api/bouts/${encodeURIComponent(boutId)}/email`,
    { method: "POST" }
  );
}

export async function emailScoutingReport(
  opponentId: number,
  fencer?: string
): Promise<{ ok: boolean; sent_to: string }> {
  const qs = fencer && fencer !== "all" ? `?fencer=${encodeURIComponent(fencer)}` : "";
  return apiFetch<{ ok: boolean; sent_to: string }>(
    `/api/opponents/${opponentId}/email${qs}`,
    { method: "POST" }
  );
}

export async function getUsageSummary(): Promise<UsageSummary> {
  return apiFetch<UsageSummary>("/api/usage");
}

export async function updateFencer(
  fencerId: number,
  updates: {
    handedness?: "Right" | "Left";
    weapon?: "Women's Foil" | "Men's Foil";
    club?: string;
    age_categories?: string;
    focus_areas?: string;
    development_profile?: string;
    notes_doc_url?: string;
  }
): Promise<Fencer> {
  const data = await apiFetch<{ fencer: Fencer }>(`/api/fencers/${fencerId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
  return data.fencer;
}

export async function listFencerNotes(fencerId: number): Promise<FencerNote[]> {
  const data = await apiFetch<{ notes: FencerNote[] }>(`/api/fencers/${fencerId}/notes`);
  return data.notes;
}

export async function deleteFencerNote(fencerId: number, noteId: number): Promise<void> {
  await apiFetch<{ deleted: boolean }>(`/api/fencers/${fencerId}/notes/${noteId}`, {
    method: "DELETE",
  });
}

export async function ingestFencerNotes(
  fencerId: number,
  files: File[],
  notesText = ""
): Promise<{ fencer: Fencer; note: FencerNote; change_summary: string }> {
  const form = new FormData();
  for (const file of files) {
    form.append("files", file);
  }
  if (notesText.trim()) {
    form.append("notes_text", notesText.trim());
  }
  return apiFetch<{ fencer: Fencer; note: FencerNote; change_summary: string }>(
    `/api/fencers/${fencerId}/notes/ingest`,
    {
      method: "POST",
      body: form,
    }
  );
}

export async function syncFencerGoogleDoc(
  fencerId: number,
  options?: { doc_url?: string; force?: boolean }
): Promise<{
  fencer: Fencer;
  note?: FencerNote;
  synced: boolean;
  status: "updated" | "up_to_date" | "empty";
  message?: string;
  change_summary?: string;
}> {
  return apiFetch(`/api/fencers/${fencerId}/notes/sync-doc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options ?? {}),
  });
}

export async function deleteFencer(fencerId: number): Promise<void> {
  await apiFetch<{ deleted: boolean }>(`/api/fencers/${fencerId}`, {
    method: "DELETE",
  });
}

export async function getAnalysisSettings(): Promise<AnalysisSettings> {
  return apiFetch<AnalysisSettings>("/api/settings/analysis");
}

export async function updateAnalysisSettings(
  updates: Partial<AnalysisSettings>
): Promise<AnalysisSettings> {
  return apiFetch<AnalysisSettings>("/api/settings/analysis", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
}
