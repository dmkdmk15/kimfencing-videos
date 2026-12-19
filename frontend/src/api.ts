import type {
  AnalysisJob,
  AuthUser,
  BoutDetail,
  BoutMetadataPayload,
  BoutSummary,
  DashboardMetrics,
  Fencer,
  OpponentScoutingCard,
  OpponentSummary,
  PickerPollResponse,
  PickerSessionResponse,
  TouchRecord,
} from "./types";

export class ApiError extends Error {
  status: number;
  code?: string;
  email?: string;

  constructor(status: number, message: string, code?: string, email?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.email = email;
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
    try {
      const payload = await res.json();
      if (typeof payload?.detail === "string") {
        message = payload.detail;
      } else if (payload?.detail && typeof payload.detail === "object") {
        message = payload.detail.message || message;
        code = payload.detail.code;
        email = payload.detail.email;
      }
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(res.status, message, code, email);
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

export async function createFencer(payload: {
  name: string;
  handedness: "Right" | "Left";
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

export async function uploadLocalBoutVideos(
  metadata: BoutMetadataPayload,
  files: File[]
): Promise<{ jobId: string; job: AnalysisJob }> {
  const form = new FormData();
  form.append("fencer_name", metadata.fencer_name);
  form.append("opponent_name", metadata.opponent_name);
  form.append("opponent_handedness", metadata.opponent_handedness);
  form.append("fencer_side", metadata.fencer_side);
  if (metadata.visual_identifier) form.append("visual_identifier", metadata.visual_identifier);
  form.append("tournament_event", metadata.tournament_event);
  if (metadata.final_score) form.append("final_score", metadata.final_score);
  if (metadata.score_progression) form.append("score_progression", metadata.score_progression);
  if (metadata.bout_date) form.append("bout_date", metadata.bout_date);
  for (const file of files) {
    form.append("files", file);
  }
  return apiFetch<{ jobId: string; job: AnalysisJob }>("/api/jobs/upload", {
    method: "POST",
    body: form,
  });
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
    fencer_side?: "Left" | "Right";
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
  timeframe: "30d" | "90d" | "season" | "all",
  opponentHandedness: "all" | "Right" | "Left" = "all"
): Promise<DashboardMetrics> {
  const params = new URLSearchParams({ timeframe });
  if (fencer && fencer !== "all") params.set("fencer", fencer);
  if (opponentHandedness !== "all") params.set("opponent_handedness", opponentHandedness);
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
): Promise<OpponentScoutingCard> {
  const qs = fencer && fencer !== "all" ? `?fencer=${encodeURIComponent(fencer)}` : "";
  const data = await apiFetch<{ scouting_card: OpponentScoutingCard }>(
    `/api/opponents/${opponentId}/resynthesize${qs}`,
    { method: "POST" }
  );
  return data.scouting_card;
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
