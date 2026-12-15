const HABIT_LABELS = {
  none: "None / Clean Touch",
  high_panic_parry: "High Panic Parry",
  collapsed_distance: "Collapsed Distance",
  passive_retreat: "Passive Retreat",
  static_feet: "Static Feet",
  predictable_tempo: "Predictable Tempo",
  counter_into_lunge: "Counter Into Lunge",
  late_takeover: "Late Takeover",
  telegraphed_finish: "Telegraphed Finish",
  missed_search: "Missed Search",
  rushed_riposte: "Rushed Riposte",
  late_finish: "Late Finish",
  positive_compact_parry_riposte: "+ Compact Parry-Riposte",
  positive_controlled_march: "+ Controlled March",
  positive_distance_pull: "+ Distance Pull",
  positive_fast_initiative: "+ Fast Initiative",
  positive_aip_disruption: "+ AiP Disruption",
};

const ZONE_LABELS = {
  own_warning_box: "Own Warning Box",
  defending_half: "Defending Half",
  middle: "Middle",
  attacking_half: "Attacking Half",
  opponent_warning_box: "Opponent Warning Box",
};

const PHASE_LABELS = {
  off_the_line: "Off the Line",
  own_march: "Own March",
  defense_vs_march: "Defense vs March",
  pull_short_takeover: "Pull Short / Takeover",
  counterattack_aip: "Counterattack / AiP",
  close_quarters: "Close Quarters",
};

const PIPELINE_STEPS = [
  "downloading",
  "downloaded",
  "compressing",
  "analyzing",
  "updating_dossier",
  "complete",
];

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function labelFor(map, key) {
  return map[key] || String(key || "").replace(/_/g, " ");
}

const TREND_COLORS = ["#e11d48", "#0369a1", "#d97706", "#059669", "#475569"];

const state = {
  authStatus: "loading",
  user: null,
  forbiddenEmail: null,
  tab: "submit",
  fencers: [],
  opponents: [],
  jobs: [],
  bouts: [],
  selectedBout: null,
  selectedOpponentCard: null,
  dashboard: null,
  dashFencer: "all",
  dashTimeframe: "all",
  habitMode: "errors",
  libFilters: { fencer: "all", opponent: "", date_from: "", date_to: "", needs_verification: false },
  dossierSearch: "",
  dossierHand: "ALL",
  form: {
    fencer_name: "Rylie Kim",
    opponent_name: "",
    opponent_handedness: "Right",
    fencer_side: "Left",
    visual_identifier: "",
    tournament_event: "",
    final_score: "",
    bout_date: new Date().toISOString().slice(0, 10),
  },
  showAddFencer: false,
  showLocalUpload: false,
  activePicker: null,
  pickerStatus: "",
  queuedNotice: null,
  formError: null,
  editedBoutSinceSync: false,
  boutStatusMsg: null,
  copiedCard: false,
};

let queuePollTimer = null;
let pickerPollTimer = null;

async function apiJson(url, options = {}) {
  const res = await fetch(url, { credentials: "include", ...options });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    let email = null;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") msg = data.detail;
      else if (data?.detail?.message) {
        msg = data.detail.message;
        email = data.detail.email || null;
      }
    } catch {
      // ignore
    }
    const err = new Error(msg);
    err.status = res.status;
    err.email = email;
    throw err;
  }
  return res.json();
}

async function refreshCoreData() {
  const [fData, oData, jData] = await Promise.all([
    apiJson("/api/fencers"),
    apiJson("/api/opponents"),
    apiJson("/api/jobs"),
  ]);
  state.fencers = fData.fencers || [];
  state.opponents = oData.opponents || [];
  state.jobs = jData.jobs || [];
  if (state.fencers.length && !state.fencers.some((f) => f.name === state.form.fencer_name)) {
    state.form.fencer_name = state.fencers[0].name;
  }
  if (state.dashFencer === "all" && state.fencers.length) {
    state.dashFencer = state.fencers[0].name;
  }
  syncQueuePolling();
}

async function refreshBouts() {
  const p = new URLSearchParams();
  if (state.libFilters.fencer !== "all") p.set("fencer", state.libFilters.fencer);
  if (state.libFilters.opponent) p.set("opponent", state.libFilters.opponent);
  if (state.libFilters.date_from) p.set("date_from", state.libFilters.date_from);
  if (state.libFilters.date_to) p.set("date_to", state.libFilters.date_to);
  if (state.libFilters.needs_verification) p.set("needs_verification", "true");
  const data = await apiJson(`/api/bouts${p.toString() ? `?${p.toString()}` : ""}`);
  state.bouts = data.bouts || [];
}

async function refreshDashboard() {
  const p = new URLSearchParams({ timeframe: state.dashTimeframe });
  if (state.dashFencer && state.dashFencer !== "all") p.set("fencer", state.dashFencer);
  state.dashboard = await apiJson(`/api/dashboard?${p.toString()}`);
}

function syncQueuePolling() {
  const activeCount = state.jobs.filter((j) =>
    ["downloading", "downloaded", "compressing", "analyzing", "updating_dossier"].includes(j.status)
  ).length;
  if (activeCount > 0 && !queuePollTimer) {
    queuePollTimer = window.setInterval(async () => {
      try {
        const [jData, oData] = await Promise.all([apiJson("/api/jobs"), apiJson("/api/opponents")]);
        state.jobs = jData.jobs || [];
        state.opponents = oData.opponents || [];
        render();
        syncQueuePolling();
      } catch {
        // ignore polling blip
      }
    }, 3000);
  } else if (activeCount === 0 && queuePollTimer) {
    window.clearInterval(queuePollTimer);
    queuePollTimer = null;
  }
}

function crossedFoilsSvg(size = 56) {
  return `
    <svg
      width="${size}"
      height="${size}"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style="display:block;color:#0f172a;flex-shrink:0;"
    >
      <line x1="7.2" y1="16.8" x2="20.4" y2="3.6" stroke-width="1.4"></line>
      <circle cx="20.7" cy="3.3" r="0.9" fill="currentColor" stroke="none"></circle>
      <path d="M 4.8 14.4 Q 8.7 15.3 9.6 19.2" stroke-width="1.6"></path>
      <line x1="6.9" y1="17.1" x2="3.4" y2="20.6" stroke-width="1.9"></line>
      <line x1="16.8" y1="16.8" x2="3.6" y2="3.6" stroke-width="1.4"></line>
      <circle cx="3.3" cy="3.3" r="0.9" fill="currentColor" stroke="none"></circle>
      <path d="M 19.2 14.4 Q 15.3 15.3 14.4 19.2" stroke-width="1.6"></path>
      <line x1="17.1" y1="17.1" x2="20.6" y2="20.6" stroke-width="1.9"></line>
    </svg>
  `;
}

function googleLogoSvg() {
  return `
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style="flex-shrink:0;">
      <path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"></path>
      <path fill="#34A853" d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24Z"></path>
      <path fill="#FBBC05" d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09Z"></path>
      <path fill="#EA4335" d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z"></path>
    </svg>
  `;
}

function renderAuthLogin() {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get("auth_error");
  return `
    <main class="auth-wrap">
      <section class="auth-card" style="max-width:24rem;text-align:center;padding:2.25rem 1.75rem;">
        <div style="display:flex;justify-content:center;margin-bottom:1.25rem;">
          ${crossedFoilsSvg(56)}
        </div>
        <h1 class="auth-title" style="font-size:1.25rem;font-weight:600;margin:0;">Kim Fencing Video Analyzer</h1>
        <p class="auth-copy" style="margin:0.5rem 0 1.75rem;color:#64748b;">
          Video Analysis Tool for the Kim Sisters
        </p>
        ${
          authError
            ? `<div class="banner banner-error" style="text-align:left;">Sign-in returned an error: <span class="mono">${esc(authError)}</span></div>`
            : ""
        }
        <a
          href="/api/auth/login"
          class="btn btn-full"
          style="background:#ffffff;color:#334155;border:1px solid #cbd5e1;display:inline-flex;align-items:center;justify-content:center;gap:0.75rem;min-height:46px;font-weight:500;"
        >
          ${googleLogoSvg()}
          <span>Sign in with Google</span>
        </a>
      </section>
    </main>
  `;
}

function renderForbidden() {
  return `
    <main class="auth-wrap">
      <section class="auth-card forbidden">
        <div class="brand-row">
          <div class="brand-icon danger">403</div>
          <div>
            <p class="eyebrow danger">HTTP 403 Forbidden</p>
            <h1 class="auth-title">Family Allowlist Required</h1>
          </div>
        </div>
        <p class="auth-copy">
          Access to the Kim Fencing Video Analyzer is restricted to approved family emails
          configured in <span class="mono">ALLOWED_EMAILS</span>.
        </p>
        ${
          state.forbiddenEmail
            ? `<div class="banner" style="background:#f8fafc;border:1px solid #e2e8f0;">Signed-in account: <strong class="mono">${esc(state.forbiddenEmail)}</strong></div>`
            : ""
        }
        <button id="btn-logout-reset" type="button" class="btn btn-primary btn-full">
          Sign out &amp; try another Google account
        </button>
      </section>
    </main>
  `;
}

function renderSubmitTab() {
  const fencerOpts = state.fencers
    .map(
      (f) =>
        `<option value="${esc(f.name)}" ${state.form.fencer_name === f.name ? "selected" : ""}>${esc(
          f.name
        )} (${esc(f.age_categories || f.handedness)})</option>`
    )
    .join("");

  const jobsHtml =
    state.jobs.length === 0
      ? `<div class="card" style="border-style:dashed;text-align:center;color:var(--muted);font-size:0.875rem;">No queued or completed jobs yet.</div>`
      : state.jobs
          .map((job) => {
            const isComplete = job.status === "complete";
            const isFailed = job.status === "failed";
            const idx = Math.max(0, PIPELINE_STEPS.indexOf(job.status));
            const badgeCls = isComplete ? "badge-green" : isFailed ? "badge-red" : "badge-blue";
            const progressBars = isFailed
              ? ""
              : `<div class="progress-6">${PIPELINE_STEPS.map(
                  (_, i) =>
                    `<div class="progress-seg ${i < idx || isComplete ? "done" : i === idx ? "active" : ""}"></div>`
                ).join("")}</div>`;
            return `
              <article class="job-item">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem;">
                  <div>
                    <strong style="font-size:0.875rem;">${esc(job.metadata.fencer_name)} vs. ${esc(
                      job.metadata.opponent_name
                    )}</strong>
                    <div style="font-size:0.75rem;color:var(--muted);">${esc(
                      job.metadata.tournament_event
                    )} · <span class="mono">${job.clip_count} clip(s)</span></div>
                  </div>
                  <span class="badge ${badgeCls}">${esc(job.status.replace(/_/g, " "))}</span>
                </div>
                ${progressBars}
                <div style="font-size:0.75rem;color:#334155;">${esc(job.status_detail)}</div>
                ${
                  job.error_message
                    ? `<div class="banner banner-error" style="margin:0;">${esc(job.error_message)}</div>`
                    : ""
                }
                <div style="display:flex;flex-wrap:wrap;gap:0.5rem;">
                  ${
                    isComplete && job.bout_id
                      ? `<button type="button" class="btn btn-primary btn-sm" data-open-bout="${esc(
                          job.bout_id
                        )}">Open Bout</button>`
                      : ""
                  }
                  ${
                    isComplete && job.opponent_id
                      ? `<button type="button" class="btn btn-secondary btn-sm" data-open-opp="${
                          job.opponent_id
                        }">Scouting Card</button>`
                      : ""
                  }
                  ${
                    isFailed && job.can_retry
                      ? `<button type="button" class="btn btn-amber btn-sm" data-retry-job="${esc(
                          job.id
                        )}">Retry Analysis</button>`
                      : ""
                  }
                  ${
                    isComplete || isFailed
                      ? `<button type="button" class="btn btn-secondary btn-sm" style="margin-left:auto;" data-delete-job="${esc(
                          job.id
                        )}">Dismiss</button>`
                      : ""
                  }
                </div>
              </article>
            `;
          })
          .join("");

  return `
    <div class="grid-2">
      <section class="card">
        <h2 class="section-title">New Bout Analysis</h2>
        <p class="section-sub">Pick all periods for a bout from Google Photos — processing runs automatically in the background.</p>

        ${state.formError ? `<div class="banner banner-error" style="margin-top:0.9rem;">${esc(state.formError)}</div>` : ""}
        ${
          state.queuedNotice
            ? `<div class="banner banner-success" style="margin-top:0.9rem;"><strong>Set &amp; Forget: Bout vs. ${esc(
                state.queuedNotice.opponent
              )} queued!</strong><br><span class="mono" style="font-size:0.75rem;">Job ${esc(
                state.queuedNotice.jobId.slice(0, 8)
              )}</span> is downloading clips server-to-server. You can close your browser.</div>`
            : ""
        }

        <div class="form-stack">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <label for="fencer-select" class="field-label">Fencer Name</label>
              <button id="toggle-add-fencer" type="button" class="btn btn-secondary btn-sm">+ Add Fencer</button>
            </div>
            <select id="fencer-select" class="select">${fencerOpts}</select>
            ${
              state.showAddFencer
                ? `<div style="display:flex;gap:0.5rem;margin-top:0.5rem;">
                     <input id="new-fencer-name" class="input" placeholder="Fencer full name" />
                     <button id="save-new-fencer" type="button" class="btn btn-primary btn-sm">Save</button>
                   </div>`
                : ""
            }
          </div>

          <div class="autocomplete-wrap">
            <label for="opponent-input" class="field-label">Opponent Name</label>
            <input id="opponent-input" class="input" value="${esc(
              state.form.opponent_name
            )}" placeholder="Start typing opponent name..." autocomplete="off" />
            <div id="opp-autocomplete" class="autocomplete-list" style="display:none;"></div>
          </div>

          <div class="row-2">
            <div>
              <span class="field-label">Opponent Handedness</span>
              <div class="segmented">
                <button type="button" class="seg-btn ${
                  state.form.opponent_handedness === "Right" ? "active" : ""
                }" data-opp-hand="Right">Right</button>
                <button type="button" class="seg-btn ${
                  state.form.opponent_handedness === "Left" ? "active" : ""
                }" data-opp-hand="Left">Left</button>
              </div>
            </div>
            <div>
              <span class="field-label">Fencer Side on Strip</span>
              <div class="segmented">
                <button type="button" class="seg-btn ${
                  state.form.fencer_side === "Left" ? "active" : ""
                }" data-fencer-side="Left">Left</button>
                <button type="button" class="seg-btn ${
                  state.form.fencer_side === "Right" ? "active" : ""
                }" data-fencer-side="Right">Right</button>
              </div>
            </div>
          </div>

          <div class="row-2">
            <div>
              <label for="tournament-input" class="field-label">Tournament / Event &amp; Round</label>
              <input id="tournament-input" class="input" value="${esc(
                state.form.tournament_event
              )}" placeholder="e.g., Dec SYC - T16" />
            </div>
            <div>
              <label for="bout-date-input" class="field-label">Bout Date</label>
              <input id="bout-date-input" type="date" class="input mono" value="${esc(state.form.bout_date)}" />
            </div>
          </div>

          <div class="row-2">
            <div>
              <label for="visual-id-input" class="field-label">Visual Identifier (Optional)</label>
              <input id="visual-id-input" class="input" value="${esc(
                state.form.visual_identifier
              )}" placeholder="e.g., shorter fencer, white socks" />
            </div>
            <div>
              <label for="scores-input" class="field-label">Final &amp; Period Scores (Optional)</label>
              <input id="scores-input" class="input mono" value="${esc(
                state.form.final_score
              )}" placeholder="e.g., 15-3; P1 10-2" />
            </div>
          </div>

          <button id="btn-start-picker" type="button" class="btn btn-primary btn-full" ${
            state.activePicker ? "disabled" : ""
          }>
            ${state.activePicker ? "Waiting for Google Photos Selection..." : "Select Videos from Google Photos"}
          </button>

          ${
            state.activePicker
              ? `<div class="banner banner-info" style="margin:0;">
                   <div>${esc(state.pickerStatus)}</div>
                   <div style="margin-top:0.5rem;display:flex;gap:0.5rem;">
                     <a href="${esc(
                       state.activePicker.autocloseUri
                     )}" target="_blank" rel="noopener noreferrer" class="btn btn-blue btn-sm">Open Google Photos Picker</a>
                     <button id="btn-cancel-picker" type="button" class="btn btn-secondary btn-sm">Cancel</button>
                   </div>
                 </div>`
              : ""
          }

          <div style="border-top:1px solid var(--line);padding-top:0.75rem;">
            <button id="btn-toggle-local" type="button" class="btn btn-secondary btn-sm">
              ${state.showLocalUpload ? "Hide direct device upload" : "Or upload video clip(s) from device"}
            </button>
            ${
              state.showLocalUpload
                ? `<div style="margin-top:0.65rem;display:flex;flex-direction:column;gap:0.5rem;">
                     <input id="local-video-files" type="file" accept="video/*" multiple />
                     <button id="btn-upload-local" type="button" class="btn btn-blue btn-sm">Queue Local Video(s)</button>
                   </div>`
                : ""
            }
          </div>
        </div>
      </section>

      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.85rem;">
          <div>
            <h2 class="section-title">Live Analysis Queue</h2>
            <p class="section-sub">Stage 1 downloads concurrently; Stage 2 processes 1 bout at a time.</p>
          </div>
          <button id="btn-refresh-jobs" type="button" class="btn btn-secondary btn-sm">Refresh</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.75rem;">${jobsHtml}</div>
      </section>
    </div>
  `;
}

function renderLibraryTab() {
  if (state.selectedBout) {
    const b = state.selectedBout;
    const touchesHtml = b.touches
      .map((t) => {
        const cls = t.needs_verification ? "verify" : t.result === "touch_for" ? "for" : "against";
        const habitOpts = Object.entries(HABIT_LABELS)
          .map(
            ([val, lbl]) =>
              `<option value="${val}" ${t.habit_tag === val ? "selected" : ""}>${esc(lbl)}</option>`
          )
          .join("");
        return `
          <div class="touch-card ${cls}">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.4rem;align-items:center;">
              <div style="display:flex;flex-wrap:wrap;gap:0.35rem;align-items:center;">
                <span class="badge" style="background:var(--ink);color:#fff;">P${t.period} · ${esc(
                  t.timestamp
                )}</span>
                ${t.score_before ? `<span class="badge badge-slate">Before ${esc(t.score_before)}</span>` : ""}
                <span class="badge badge-slate">${esc(labelFor(ZONE_LABELS, t.strip_zone))}</span>
                <span class="badge badge-slate">${esc(labelFor(PHASE_LABELS, t.phase))}</span>
                ${
                  t.opp_tendency
                    ? `<span class="badge badge-blue mono">opp:${esc(t.opp_tendency)}</span>`
                    : ""
                }
              </div>
              <label style="font-size:0.75rem;font-weight:600;color:#92400e;display:inline-flex;align-items:center;gap:0.3rem;">
                <input type="checkbox" data-touch-verify="${t.id}" ${t.needs_verification ? "checked" : ""} />
                Needs verification
              </label>
            </div>
            <div class="row-4">
              <select class="select" aria-label="Touch Result" data-touch-result="${t.id}">
                <option value="touch_for" ${t.result === "touch_for" ? "selected" : ""}>Touch For (Green)</option>
                <option value="touch_against" ${
                  t.result === "touch_against" ? "selected" : ""
                }>Touch Against (Red)</option>
              </select>
              <select class="select" aria-label="Error Type" data-touch-errortype="${t.id}">
                <option value="none" ${t.error_type === "none" ? "selected" : ""}>Error: None</option>
                <option value="tactical" ${t.error_type === "tactical" ? "selected" : ""}>Tactical Error</option>
                <option value="execution" ${t.error_type === "execution" ? "selected" : ""}>Execution Error</option>
                <option value="both" ${t.error_type === "both" ? "selected" : ""}>Both (Tac + Exec)</option>
              </select>
              <select class="select" aria-label="Habit Tag" data-touch-habit="${t.id}">${habitOpts}</select>
              <textarea rows="2" class="textarea" aria-label="Action Summary" data-touch-summary="${t.id}">${esc(
          t.action_summary
        )}</textarea>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div style="display:flex;flex-direction:column;gap:1rem;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;">
          <button id="btn-back-library" type="button" class="btn btn-secondary btn-sm">Back to Bout Library</button>
          <div style="display:flex;flex-wrap:wrap;gap:0.5rem;">
            <button id="btn-open-bout-opp" type="button" class="btn btn-secondary btn-sm" data-open-opp="${
              b.opponent_id
            }">Open ${esc(b.opponent_name)} Card</button>
            <button id="btn-resync-bout" type="button" class="btn ${
              state.editedBoutSinceSync ? "btn-amber" : "btn-primary"
            } btn-sm">Re-synthesize Opponent Dossier</button>
          </div>
        </div>

        ${
          state.boutStatusMsg
            ? `<div class="banner banner-success" style="margin:0;">${esc(state.boutStatusMsg)}</div>`
            : ""
        }

        <section class="card" style="display:flex;flex-direction:column;gap:0.9rem;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;">
            <div>
              <p class="eyebrow">${esc(b.tournament_event)} · <span class="mono">${esc(b.bout_date)}</span></p>
              <h2 class="section-title" style="font-size:1.3rem;margin-top:0.2rem;">${esc(
                b.fencer_name
              )} vs. ${esc(b.opponent_name)}</h2>
              <p class="section-sub">${esc(b.fencer_name)} on ${esc(b.fencer_side)} · Opponent ${esc(
      b.opponent_handedness
    )}-handed${b.visual_identifier ? ` · ID: ${esc(b.visual_identifier)}` : ""}</p>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:0.4rem;align-items:center;">
              ${b.final_score ? `<span class="badge badge-slate mono">${esc(b.final_score)}</span>` : ""}
              ${
                b.outcome
                  ? `<span class="badge ${b.outcome === "W" ? "badge-green" : "badge-red"} mono">${
                      b.outcome === "W" ? "WIN" : "LOSS"
                    } (${b.touches_for}-${b.touches_against})</span>`
                  : ""
              }
            </div>
          </div>

          <div class="banner" style="background:#f8fafc;border:1px solid var(--line);margin:0;">
            <strong>Executive Summary:</strong> ${esc(b.bout_summary)}
          </div>

          <div class="row-2">
            <div class="banner banner-success" style="margin:0;">
              <strong>What Worked (Scoring Engines)</strong>
              <ul class="list-clean">${b.what_worked.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
            </div>
            <div class="banner" style="background:#ffffff;border:1px solid var(--line);margin:0;">
              <strong>Opponent Mid-Bout Adjustments</strong>
              <ul class="list-clean">${(b.opponent_adjustments || [])
                .map((w) => `<li>${esc(w)}</li>`)
                .join("")}</ul>
            </div>
            <div class="banner banner-error" style="margin:0;">
              <strong>Tactical Mistakes (${b.tactical_touch_errors} touch errors)</strong>
              <ul class="list-clean">${b.tactical_mistakes.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
            </div>
            <div class="banner banner-amber" style="margin:0;">
              <strong>Execution Errors (${b.execution_touch_errors} touch errors)</strong>
              <ul class="list-clean">${(b.execution_errors || [])
                .map((w) => `<li>${esc(w)}</li>`)
                .join("")}</ul>
            </div>
          </div>
        </section>

        <section class="card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.75rem;">
            <div>
              <h3 class="section-title">Touch-by-Touch Log (${b.touches.length})</h3>
              <p class="section-sub">Edit result, error type, habit tag, action summary, or verification flag inline.</p>
            </div>
            ${
              b.verification_count > 0
                ? `<span class="badge badge-amber">${b.verification_count} flagged for review</span>`
                : ""
            }
          </div>
          <div style="display:flex;flex-direction:column;gap:0.75rem;">${touchesHtml}</div>
        </section>
      </div>
    `;
  }

  const fencerOpts = [
    `<option value="all" ${state.libFilters.fencer === "all" ? "selected" : ""}>All Fencers</option>`,
    ...state.fencers.map(
      (f) =>
        `<option value="${esc(f.name)}" ${state.libFilters.fencer === f.name ? "selected" : ""}>${esc(
          f.name
        )}</option>`
    ),
  ].join("");

  const cardsHtml =
    state.bouts.length === 0
      ? `<div class="card" style="border-style:dashed;text-align:center;color:var(--muted);">No analyzed bouts match the selected filters yet.</div>`
      : `<div class="grid-cards">${state.bouts
          .map(
            (b) => `
          <button type="button" class="card clickable-card" data-open-bout="${esc(b.id)}">
            <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:flex-start;">
              <div>
                <p class="eyebrow">${esc(b.tournament_event)} · <span class="mono">${esc(b.bout_date)}</span></p>
                <h3 class="section-title" style="margin-top:0.2rem;">${esc(b.fencer_name)} vs. ${esc(
              b.opponent_name
            )}</h3>
              </div>
              <div style="display:flex;gap:0.35rem;align-items:center;flex-shrink:0;">
                ${b.final_score ? `<span class="badge badge-slate mono">${esc(b.final_score.split(";")[0])}</span>` : ""}
                ${
                  b.outcome
                    ? `<span class="badge ${b.outcome === "W" ? "badge-green" : "badge-red"} mono">${
                        b.outcome
                      }</span>`
                    : ""
                }
              </div>
            </div>
            <p class="section-sub line-clamp-2" style="margin-top:0.5rem;">${esc(b.bout_summary)}</p>
            <div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-top:0.75rem;">
              <span class="badge badge-slate mono">${b.touches_for}F / ${b.touches_against}A</span>
              <span class="badge badge-red">Tactical: ${b.tactical_touch_errors}</span>
              <span class="badge badge-amber">Execution: ${b.execution_touch_errors}</span>
              ${
                b.verification_count > 0
                  ? `<span class="badge badge-amber" style="margin-left:auto;">${b.verification_count} verify</span>`
                  : ""
              }
            </div>
          </button>`
          )
          .join("")}</div>`;

  return `
    <div style="display:flex;flex-direction:column;gap:1rem;">
      <section class="card">
        <div class="row-5">
          <div>
            <label for="lib-fencer" class="field-label">Fencer</label>
            <select id="lib-fencer" class="select">${fencerOpts}</select>
          </div>
          <div>
            <label for="lib-opp" class="field-label">Opponent</label>
            <input id="lib-opp" class="input" value="${esc(
              state.libFilters.opponent
            )}" placeholder="Search opponent..." />
          </div>
          <div>
            <label for="lib-from" class="field-label">From Date</label>
            <input id="lib-from" type="date" class="input mono" value="${esc(state.libFilters.date_from)}" />
          </div>
          <div>
            <label for="lib-to" class="field-label">To Date</label>
            <input id="lib-to" type="date" class="input mono" value="${esc(state.libFilters.date_to)}" />
          </div>
          <div>
            <label style="min-height:44px;display:flex;align-items:center;gap:0.45rem;border:1px solid var(--line);border-radius:0.75rem;background:#f8fafc;padding:0 0.75rem;font-size:0.75rem;font-weight:600;cursor:pointer;">
              <input id="lib-verify" type="checkbox" ${state.libFilters.needs_verification ? "checked" : ""} />
              Needs Verification Only
            </label>
          </div>
        </div>
      </section>
      ${cardsHtml}
    </div>
  `;
}

function renderHabitTrendSvg(tags, series) {
  if (!tags || tags.length === 0 || !series || series.length === 0) {
    return `<div style="height:12rem;border:1px dashed var(--line);border-radius:0.75rem;display:flex;align-items:center;justify-content:center;font-size:0.75rem;color:var(--muted);">No trend points yet for recurring habit errors.</div>`;
  }
  const width = 460;
  const height = 180;
  const padL = 28;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxY = Math.max(2, ...series.flatMap((pt) => tags.map((tag) => pt.counts[tag] ?? 0)));

  const xForIdx = (idx) => (series.length === 1 ? padL + plotW / 2 : padL + (idx / (series.length - 1)) * plotW);
  const yForVal = (val) => padT + plotH - (val / maxY) * plotH;

  const gridTicks = [0, Math.ceil(maxY / 2), maxY]
    .map((tick) => {
      const y = yForVal(tick);
      return `<line x1="${padL}" x2="${width - padR}" y1="${y}" y2="${y}" stroke="#E2E8F0" stroke-dasharray="3 3" /><text x="${
        padL - 6
      }" y="${y + 3}" text-anchor="end" font-size="10" fill="#64748B" font-family="monospace">${tick}</text>`;
    })
    .join("");

  const seriesSvg = tags
    .map((tag, tagIdx) => {
      const color = TREND_COLORS[tagIdx % TREND_COLORS.length];
      const pts = series.map((pt, idx) => `${xForIdx(idx)},${yForVal(pt.counts[tag] ?? 0)}`).join(" ");
      const line =
        series.length > 1
          ? `<polyline fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />`
          : "";
      const dots = series
        .map(
          (pt, idx) =>
            `<circle cx="${xForIdx(idx)}" cy="${yForVal(pt.counts[tag] ?? 0)}" r="3.8" fill="${color}" />`
        )
        .join("");
      return line + dots;
    })
    .join("");

  const xLabels = series
    .map((pt, idx) => {
      if (series.length > 6 && idx !== 0 && idx !== series.length - 1 && idx % 2 !== 0) return "";
      return `<text x="${xForIdx(idx)}" y="${
        height - 6
      }" text-anchor="middle" font-size="9" fill="#64748B" font-family="monospace">${esc(
        pt.bout_date.slice(5)
      )}</text>`;
    })
    .join("");

  const legend = tags
    .map(
      (tag, idx) =>
        `<span class="legend-chip"><span class="legend-dot" style="background:${
          TREND_COLORS[idx % TREND_COLORS.length]
        }"></span>${esc(labelFor(HABIT_LABELS, tag))}</span>`
    )
    .join("");

  return `
    <div style="display:flex;flex-direction:column;gap:0.75rem;">
      <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:11.5rem;overflow:visible;" role="img" aria-label="Habit error trends over time">
        ${gridTicks}
        ${seriesSvg}
        ${xLabels}
      </svg>
      <div class="legend-row">${legend}</div>
    </div>
  `;
}

function renderDashboardTab() {
  const m = state.dashboard;
  const fencerOpts = [
    `<option value="all" ${state.dashFencer === "all" ? "selected" : ""}>All Fencers</option>`,
    ...state.fencers.map(
      (f) =>
        `<option value="${esc(f.name)}" ${state.dashFencer === f.name ? "selected" : ""}>${esc(
          f.name
        )}</option>`
    ),
  ].join("");

  const tfButtons = [
    ["30d", "30d"],
    ["90d", "90d"],
    ["season", "Season"],
    ["all", "All Time"],
  ]
    .map(
      ([val, lbl]) =>
        `<button type="button" class="seg-btn ${
          state.dashTimeframe === val ? "active" : ""
        }" data-timeframe="${val}">${lbl}</button>`
    )
    .join("");

  let bodyHtml = `<div class="card" style="text-align:center;color:var(--muted);">Loading metrics...</div>`;
  if (m && m.summary.bouts_count === 0) {
    bodyHtml = `<div class="card" style="border-style:dashed;text-align:center;color:var(--muted);">No bouts logged in this timeframe yet.</div>`;
  } else if (m) {
    const isErrors = state.habitMode === "errors";
    const items = isErrors ? m.habit_errors || [] : m.positive_habits || [];
    const maxItem = Math.max(1, ...items.map((h) => h.count));
    const habitBars = items
      .map((h) => {
        const pct = isErrors ? h.pct_of_touches_against : h.pct_of_touches_for;
        return `
      <div style="display:flex;flex-direction:column;gap:0.25rem;">
        <div style="display:flex;justify-content:space-between;font-size:0.75rem;">
          <strong>${esc(labelFor(HABIT_LABELS, h.habit_tag))}</strong>
          <span class="mono">${h.count} (${pct}%)</span>
        </div>
        <div class="bar-track"><div class="${isErrors ? "bar-red" : "bar-green"}" style="width:${Math.max(
          8,
          (h.count / maxItem) * 100
        )}%"></div></div>
      </div>`;
      })
      .join("");

    const zonesHtml = (m.strip_zones || [])
      .map((z) => {
        const fPct = z.total ? (z.touches_for / z.total) * 100 : 0;
        const aPct = z.total ? (z.touches_against / z.total) * 100 : 0;
        return `
        <div class="job-item">
          <strong style="font-size:0.75rem;">${esc(labelFor(ZONE_LABELS, z.strip_zone))}</strong>
          <div style="display:flex;justify-content:space-between;align-items:baseline;">
            <span class="mono" style="font-size:1.1rem;font-weight:800;">${z.win_pct}%</span>
            <span class="mono" style="font-size:0.75rem;color:var(--muted);">${z.touches_for}F / ${
          z.touches_against
        }A</span>
          </div>
          <div class="bar-track"><div class="bar-green" style="width:${fPct}%"></div><div class="bar-red" style="width:${aPct}%"></div></div>
        </div>`;
      })
      .join("");

    const ratioBars = (m.error_ratio_series || [])
      .map(
        (r) => `
      <div style="display:flex;flex-direction:column;gap:0.25rem;">
        <div style="display:flex;justify-content:space-between;font-size:0.75rem;gap:0.5rem;">
          <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.label)}</strong>
          <span class="mono" style="flex-shrink:0;">T:${r.tactical} · E:${r.execution}${
          r.both > 0 ? ` · B:${r.both}` : ""
        }</span>
        </div>
        <div class="bar-track">
          <div class="bar-red" style="width:${r.tactical_pct}%"></div>
          <div class="bar-amber" style="width:${r.execution_pct}%"></div>
          <div class="bar-slate" style="width:${r.both_pct}%"></div>
        </div>
      </div>`
      )
      .join("");

    bodyHtml = `
      <div class="grid-4">
        <div class="card">
          <p class="eyebrow">Bouts Logged</p>
          <p class="mono" style="font-size:1.5rem;font-weight:800;margin-top:0.25rem;">${m.summary.bouts_count}</p>
          <p class="section-sub">${m.summary.total_touches} total touches</p>
        </div>
        <div class="card">
          <p class="eyebrow">Touch Efficiency</p>
          <p class="mono" style="font-size:1.5rem;font-weight:800;color:var(--green);margin-top:0.25rem;">${
            m.summary.touch_win_pct
          }%</p>
          <p class="section-sub mono">${m.summary.touches_for}F / ${m.summary.touches_against}A</p>
        </div>
        <div class="card">
          <p class="eyebrow">Top Costly Leak</p>
          <p style="font-size:0.9rem;font-weight:700;color:var(--red);margin-top:0.35rem;">${
            m.summary.top_error_habit ? esc(labelFor(HABIT_LABELS, m.summary.top_error_habit)) : "None"
          }</p>
          <p class="section-sub">${
            m.habit_errors?.[0] ? `${m.habit_errors[0].count} touches against` : "0 error tags"
          }</p>
        </div>
        <div class="card">
          <p class="eyebrow">Top Scoring Engine</p>
          <p style="font-size:0.9rem;font-weight:700;color:var(--green);margin-top:0.35rem;">${
            m.summary.top_positive_habit ? esc(labelFor(HABIT_LABELS, m.summary.top_positive_habit)) : "None"
          }</p>
          <p class="section-sub">${m.summary.needs_verification_count} touches flagged review</p>
        </div>
      </div>

      <div class="grid-equal-2">
        <section class="card" style="display:flex;flex-direction:column;gap:0.75rem;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:0.5rem;">
            <div>
              <h3 class="section-title">${
                isErrors ? "Recurring Habits Costing Touches" : "Repeatable Positive Engines"
              }</h3>
              <p class="section-sub">${
                isErrors
                  ? "Ranked habit_tag frequency on touches against"
                  : "Ranked positive habit_tag frequency on touches for"
              }</p>
            </div>
            <div class="segmented" style="width:auto;min-width:9rem;">
              <button type="button" class="seg-btn ${isErrors ? "active" : ""}" data-habit-mode="errors">Leaks</button>
              <button type="button" class="seg-btn ${!isErrors ? "active" : ""}" data-habit-mode="positive">Strengths</button>
            </div>
          </div>
          ${habitBars || `<p class="section-sub">No matching habit tags recorded yet.</p>`}
        </section>

        <section class="card" style="display:flex;flex-direction:column;gap:0.75rem;">
          <div>
            <h3 class="section-title">Top Error Habits Over Time</h3>
            <p class="section-sub">Per-bout touch leak count across logged bouts</p>
          </div>
          ${renderHabitTrendSvg(m.top_error_tags, m.habit_trend_series)}
        </section>
      </div>

      <section class="card" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
          <div>
            <h3 class="section-title">Touch Win/Loss by Strip Zone</h3>
            <p class="section-sub">Left-to-right progression from Own Warning Box through Opponent Warning Box</p>
          </div>
          <div style="display:flex;gap:0.75rem;font-size:0.75rem;font-weight:600;">
            <span style="color:var(--green);">Touch For</span>
            <span style="color:var(--red);">Touch Against</span>
          </div>
        </div>
        <div class="grid-5">${zonesHtml}</div>
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
          <div>
            <h3 class="section-title">Tactical vs. Execution Error Ratio Over Time</h3>
            <p class="section-sub">Wrong plan/tempo/zone (Tactical) vs. right read with missed blade/distance finish (Execution)</p>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:0.35rem;">
            <span class="badge badge-red mono">Tactical ${m.error_type_totals.tactical_pct}% (${
      m.error_type_totals.tactical
    })</span>
            <span class="badge badge-amber mono">Execution ${m.error_type_totals.execution_pct}% (${
      m.error_type_totals.execution
    })</span>
            ${
              m.error_type_totals.both > 0
                ? `<span class="badge badge-slate mono">Both ${m.error_type_totals.both_pct}% (${m.error_type_totals.both})</span>`
                : ""
            }
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.65rem;">${ratioBars}</div>
      </section>
    `;
  }

  return `
    <div style="display:flex;flex-direction:column;gap:1rem;">
      <section class="card row-2" style="align-items:center;">
        <div>
          <label for="dash-fencer" class="field-label">Fencer</label>
          <select id="dash-fencer" class="select">${fencerOpts}</select>
        </div>
        <div>
          <span class="field-label">Timeframe</span>
          <div class="segmented cols-4">${tfButtons}</div>
        </div>
      </section>
      ${bodyHtml}
    </div>
  `;
}

function renderDossiersTab() {
  if (state.selectedOpponentCard) {
    const c = state.selectedOpponentCard;
    const d = c.dossier;
    return `
      <div style="display:flex;flex-direction:column;gap:1rem;">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">
          <button id="btn-back-opponents" type="button" class="btn btn-secondary btn-sm">Opponent Directory</button>
          <div style="display:flex;gap:0.5rem;">
            <button id="btn-refresh-card" type="button" class="btn btn-secondary btn-sm">Refresh Card</button>
            <button id="btn-copy-card" type="button" class="btn btn-primary btn-sm">${
              state.copiedCard ? "Copied!" : "Copy Scouting Card"
            }</button>
          </div>
        </div>

        <article class="card scouting-card" style="width:100%;min-width:0;">
          <header style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:0.75rem;border-bottom:1px solid var(--line);padding-bottom:0.9rem;">
            <div>
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.5rem;">
                <span class="badge" style="background:var(--ink);color:#fff;">${esc(
                  c.opponent.handedness
                )}-Handed Foil</span>
                <span class="mono" style="font-size:0.75rem;color:var(--muted);">${
                  c.opponent.bouts_count
                } bout(s) logged</span>
              </div>
              <h2 class="section-title" style="font-size:1.5rem;margin-top:0.35rem;">${esc(c.opponent.name)}</h2>
            </div>
            <div style="text-align:right;">
              <p class="eyebrow">Head-to-Head</p>
              <p class="mono" style="font-size:1.5rem;font-weight:800;">${esc(c.opponent.record_label)}</p>
            </div>
          </header>

          ${
            d
              ? `
            <p style="font-size:0.9375rem;line-height:1.55;color:#334155;">${esc(d.opponent_style_profile)}</p>
            <div>
              <p class="field-label">Current Vulnerabilities &amp; Rematch Game Plan (3–5 Concrete Cues)</p>
              <div style="display:flex;flex-direction:column;gap:0.6rem;">
                ${d.rematch_game_plan
                  .map(
                    (cue, i) => `
                  <div class="job-item">
                    <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:center;">
                      <strong style="font-size:0.875rem;">${i + 1}. ${esc(cue.cue_title)}</strong>
                      <span class="badge badge-blue mono">${esc(cue.strip_zone)}</span>
                    </div>
                    <p style="font-size:0.8125rem;color:#334155;">${esc(cue.execution_detail)}</p>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>
            <div class="row-2">
              <div class="banner banner-success" style="margin:0;">
                <strong>What Worked Previously</strong>
                <ul class="list-clean">${d.what_has_worked.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
              </div>
              <div class="banner banner-error" style="margin:0;">
                <strong>Traps &amp; Habits to Avoid</strong>
                <ul class="list-clean">${d.traps_to_avoid.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
              </div>
            </div>
            <div>
              <p class="field-label">How They Adjusted &amp; Tendencies to Watch</p>
              <p style="font-size:0.875rem;line-height:1.5;color:#334155;">${esc(d.evolution_and_adjustments)}</p>
              ${
                c.top_tendencies && c.top_tendencies.length > 0
                  ? `<div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-top:0.6rem;">${c.top_tendencies
                      .map((t) => `<span class="badge badge-slate mono">${esc(t.tag)} (${t.count})</span>`)
                      .join("")}</div>`
                  : ""
              }
            </div>`
              : `<p class="section-sub">Dossier not generated yet.</p>`
          }

          <div style="border-top:1px solid var(--line);padding-top:0.85rem;">
            <p class="field-label">Underlying Logged Bouts (${c.bouts.length})</p>
            <div style="display:flex;flex-direction:column;gap:0.45rem;">
              ${c.bouts
                .map(
                  (b) => `
                <button type="button" class="btn btn-secondary" style="justify-content:space-between;flex-wrap:wrap;text-align:left;gap:0.4rem;" data-open-bout="${esc(
                  b.id
                )}">
                  <span style="min-width:0;">${esc(b.tournament_event)} · ${esc(b.fencer_name)} · <span class="mono">${esc(
                    b.bout_date
                  )}</span></span>
                  <span style="display:inline-flex;align-items:center;gap:0.4rem;flex-shrink:0;">
                    <span class="mono">${esc(b.final_score || `${b.touches_for}-${b.touches_against}`)}</span>
                    ${
                      b.outcome
                        ? `<span class="badge ${b.outcome === "W" ? "badge-green" : "badge-red"} mono">${
                            b.outcome
                          }</span>`
                        : ""
                    }
                  </span>
                </button>`
                )
                .join("")}
            </div>
          </div>
        </article>
      </div>
    `;
  }

  const filtered = state.opponents.filter((o) => {
    if (state.dossierHand !== "ALL" && o.handedness !== state.dossierHand) return false;
    if (
      state.dossierSearch.trim() &&
      !o.name.toLowerCase().includes(state.dossierSearch.trim().toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return `
    <div style="display:flex;flex-direction:column;gap:1rem;">
      <section class="card row-2">
        <input id="dossier-search" class="input" value="${esc(
          state.dossierSearch
        )}" placeholder="Search opponent directory by name..." />
        <div class="segmented cols-3">
          <button type="button" class="seg-btn ${state.dossierHand === "ALL" ? "active" : ""}" data-hand="ALL">All</button>
          <button type="button" class="seg-btn ${
            state.dossierHand === "Right" ? "active" : ""
          }" data-hand="Right">Right</button>
          <button type="button" class="seg-btn ${
            state.dossierHand === "Left" ? "active" : ""
          }" data-hand="Left">Left</button>
        </div>
      </section>
      <div class="grid-cards">
        ${filtered
          .map(
            (o) => `
          <button type="button" class="card clickable-card" data-open-opp="${o.id}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem;">
              <div>
                <h3 class="section-title">${esc(o.name)}</h3>
                <p class="section-sub">${esc(o.handedness)}-Handed · ${o.bouts_count} bout(s)${
              o.last_bout_date ? ` · Last: ${esc(o.last_bout_date)}` : ""
            }</p>
              </div>
              <span class="badge badge-slate mono">H2H ${esc(o.record_label)}</span>
            </div>
            ${
              o.style_preview
                ? `<p class="section-sub line-clamp-2" style="margin-top:0.5rem;">${esc(o.style_preview)}</p>`
                : ""
            }
          </button>`
          )
          .join("")}
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  if (state.authStatus === "loading") {
    root.innerHTML = `<div class="loading-shell">Loading Kim Fencing Video Analyzer...</div>`;
    return;
  }
  if (state.authStatus === "forbidden") {
    root.innerHTML = renderForbidden();
    document.getElementById("btn-logout-reset")?.addEventListener("click", handleLogout);
    return;
  }
  if (state.authStatus === "unauth") {
    root.innerHTML = renderAuthLogin();
    return;
  }

  const activeJobsCount = state.jobs.filter((j) =>
    ["downloading", "downloaded", "compressing", "analyzing", "updating_dossier"].includes(j.status)
  ).length;

  const tabs = [
    { id: "submit", label: "Submit & Queue", short: "Submit" },
    { id: "library", label: "Bout Library", short: "Bouts" },
    { id: "dashboard", label: "Habits & Trends", short: "Habits" },
    { id: "dossiers", label: "Scouting Cards", short: "Scouting" },
  ];

  const body =
    state.tab === "submit"
      ? renderSubmitTab()
      : state.tab === "library"
      ? renderLibraryTab()
      : state.tab === "dashboard"
      ? renderDashboardTab()
      : renderDossiersTab();

  root.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-inner">
          <div style="display:flex;align-items:center;gap:0.6rem;">
            ${crossedFoilsSvg(32)}
            <div>
              <strong style="font-size:0.95rem;font-weight:600;">Kim Fencing Video Analyzer</strong>
              <div style="font-size:0.7rem;color:var(--muted);">Video Analysis Tool for the Kim Sisters</div>
            </div>
          </div>

          <nav class="nav-desktop" aria-label="Primary navigation">
            ${tabs
              .map(
                (t) => `
              <button type="button" class="nav-btn ${state.tab === t.id ? "active" : ""}" data-tab="${t.id}">
                <span>${t.label}</span>
                ${t.id === "submit" && activeJobsCount > 0 ? `<span class="queue-pill">${activeJobsCount}</span>` : ""}
              </button>`
              )
              .join("")}
          </nav>

          <div class="user-actions">
            <span class="user-chip">${esc(state.user?.email)}</span>
            <button id="btn-logout" type="button" class="btn btn-secondary btn-sm">Sign out</button>
          </div>
        </div>
      </header>

      <main class="main-wrap">${body}</main>

      <nav class="nav-mobile" aria-label="Mobile navigation">
        ${tabs
          .map(
            (t) => `
          <button type="button" class="nav-mobile-btn ${state.tab === t.id ? "active" : ""}" data-tab="${t.id}">
            <span>${t.short}</span>
          </button>`
          )
          .join("")}
      </nav>
    </div>
  `;

  bindEvents();
}

async function handleLogout() {
  await apiJson("/api/auth/logout", { method: "POST" });
  if (window.location.pathname === "/forbidden") {
    window.history.replaceState({}, "", "/");
  }
  state.authStatus = "unauth";
  state.user = null;
  state.forbiddenEmail = null;
  render();
}

async function openBoutDetail(boutId) {
  const data = await apiJson(`/api/bouts/${encodeURIComponent(boutId)}`);
  state.selectedBout = data.bout;
  state.editedBoutSinceSync = false;
  state.boutStatusMsg = null;
  state.tab = "library";
  render();
}

async function openOpponentCard(opponentId) {
  state.selectedOpponentCard = await apiJson(`/api/opponents/${opponentId}`);
  state.copiedCard = false;
  state.tab = "dossiers";
  render();
}

function bindEvents() {
  document.getElementById("btn-logout")?.addEventListener("click", handleLogout);

  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.addEventListener("click", async () => {
      state.tab = el.getAttribute("data-tab");
      if (state.tab === "library" && !state.selectedBout) await refreshBouts();
      if (state.tab === "dashboard") await refreshDashboard();
      window.scrollTo(0, 0);
      render();
    });
  });

  document.querySelectorAll("[data-open-bout]").forEach((el) => {
    el.addEventListener("click", () => void openBoutDetail(el.getAttribute("data-open-bout")));
  });

  document.querySelectorAll("[data-open-opp]").forEach((el) => {
    el.addEventListener("click", () => void openOpponentCard(Number(el.getAttribute("data-open-opp"))));
  });

  // Submit & Queue events
  document.getElementById("fencer-select")?.addEventListener("change", (e) => {
    state.form.fencer_name = e.target.value;
  });
  document.getElementById("toggle-add-fencer")?.addEventListener("click", () => {
    state.showAddFencer = !state.showAddFencer;
    render();
  });
  document.getElementById("save-new-fencer")?.addEventListener("click", async () => {
    const inp = document.getElementById("new-fencer-name");
    const name = inp?.value?.trim();
    if (!name) return;
    const res = await apiJson("/api/fencers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, handedness: "Right" }),
    });
    await refreshCoreData();
    state.form.fencer_name = res.fencer.name;
    state.showAddFencer = false;
    render();
  });

  const oppInp = document.getElementById("opponent-input");
  const oppList = document.getElementById("opp-autocomplete");
  if (oppInp && oppList) {
    const showMatches = () => {
      const q = oppInp.value.trim().toLowerCase();
      const matches = state.opponents.filter((o) => !q || o.name.toLowerCase().includes(q)).slice(0, 8);
      if (matches.length === 0) {
        oppList.style.display = "none";
        return;
      }
      oppList.innerHTML = matches
        .map(
          (m) =>
            `<button type="button" class="autocomplete-btn" data-pick-opp="${esc(m.name)}" data-pick-hand="${esc(
              m.handedness
            )}"><span>${esc(m.name)}</span><span class="mono">${esc(m.handedness)} · ${esc(
              m.record_label
            )}</span></button>`
        )
        .join("");
      oppList.style.display = "block";
      oppList.querySelectorAll("[data-pick-opp]").forEach((btn) => {
        btn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          state.form.opponent_name = btn.getAttribute("data-pick-opp");
          state.form.opponent_handedness = btn.getAttribute("data-pick-hand");
          oppList.style.display = "none";
          render();
        });
      });
    };
    oppInp.addEventListener("input", () => {
      state.form.opponent_name = oppInp.value;
      showMatches();
    });
    oppInp.addEventListener("focus", showMatches);
    oppInp.addEventListener("blur", () => window.setTimeout(() => (oppList.style.display = "none"), 150));
  }

  document.querySelectorAll("[data-opp-hand]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.form.opponent_handedness = btn.getAttribute("data-opp-hand");
      render();
    });
  });
  document.querySelectorAll("[data-fencer-side]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.form.fencer_side = btn.getAttribute("data-fencer-side");
      render();
    });
  });

  document.getElementById("tournament-input")?.addEventListener("input", (e) => {
    state.form.tournament_event = e.target.value;
  });
  document.getElementById("bout-date-input")?.addEventListener("change", (e) => {
    state.form.bout_date = e.target.value;
  });
  document.getElementById("visual-id-input")?.addEventListener("input", (e) => {
    state.form.visual_identifier = e.target.value;
  });
  document.getElementById("scores-input")?.addEventListener("input", (e) => {
    state.form.final_score = e.target.value;
  });

  document.getElementById("btn-start-picker")?.addEventListener("click", async () => {
    if (!state.form.opponent_name.trim() || !state.form.tournament_event.trim()) {
      state.formError = "Opponent Name and Tournament / Event & Round are required.";
      render();
      return;
    }
    state.formError = null;
    state.queuedNotice = null;
    try {
      const session = await apiJson("/api/picker/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.form),
      });
      state.activePicker = session;
      state.pickerStatus = "Waiting for video selection in Google Photos...";
      window.open(session.autocloseUri, "_blank", "noopener,noreferrer");
      render();

      const poll = async (delay) => {
        try {
          const res = await apiJson(`/api/picker/sessions/${encodeURIComponent(session.sessionId)}`);
          if (res.mediaItemsSet && res.jobId) {
            state.activePicker = null;
            state.queuedNotice = { jobId: res.jobId, opponent: state.form.opponent_name };
            await refreshCoreData();
            render();
            return;
          }
          pickerPollTimer = window.setTimeout(() => void poll(res.pollIntervalMs || delay), res.pollIntervalMs || delay);
        } catch (err) {
          state.activePicker = null;
          state.formError = err.message;
          render();
        }
      };
      pickerPollTimer = window.setTimeout(() => void poll(session.pollIntervalMs), session.pollIntervalMs);
    } catch (err) {
      state.formError = err.message;
      render();
    }
  });

  document.getElementById("btn-cancel-picker")?.addEventListener("click", () => {
    if (pickerPollTimer) window.clearTimeout(pickerPollTimer);
    state.activePicker = null;
    render();
  });

  document.getElementById("btn-toggle-local")?.addEventListener("click", () => {
    state.showLocalUpload = !state.showLocalUpload;
    render();
  });

  document.getElementById("btn-upload-local")?.addEventListener("click", async () => {
    const fileInput = document.getElementById("local-video-files");
    const files = Array.from(fileInput?.files || []);
    if (!state.form.opponent_name.trim() || !state.form.tournament_event.trim() || files.length === 0) {
      state.formError = "Enter opponent, tournament, and select at least one video file.";
      render();
      return;
    }
    const fd = new FormData();
    Object.entries(state.form).forEach(([k, v]) => {
      if (v) fd.append(k, v);
    });
    files.forEach((f) => fd.append("files", f));
    const res = await apiJson("/api/jobs/upload", { method: "POST", body: fd });
    state.queuedNotice = { jobId: res.jobId, opponent: state.form.opponent_name };
    state.showLocalUpload = false;
    await refreshCoreData();
    render();
  });

  document.getElementById("btn-refresh-jobs")?.addEventListener("click", async () => {
    await refreshCoreData();
    render();
  });

  document.querySelectorAll("[data-retry-job]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiJson(`/api/jobs/${encodeURIComponent(btn.getAttribute("data-retry-job"))}/retry`, {
        method: "POST",
      });
      await refreshCoreData();
      render();
    });
  });

  document.querySelectorAll("[data-delete-job]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiJson(`/api/jobs/${encodeURIComponent(btn.getAttribute("data-delete-job"))}`, {
        method: "DELETE",
      });
      await refreshCoreData();
      render();
    });
  });

  // Library events
  document.getElementById("lib-fencer")?.addEventListener("change", async (e) => {
    state.libFilters.fencer = e.target.value;
    await refreshBouts();
    render();
  });
  document.getElementById("lib-opp")?.addEventListener("input", async (e) => {
    state.libFilters.opponent = e.target.value;
    await refreshBouts();
    render();
  });
  document.getElementById("lib-from")?.addEventListener("change", async (e) => {
    state.libFilters.date_from = e.target.value;
    await refreshBouts();
    render();
  });
  document.getElementById("lib-to")?.addEventListener("change", async (e) => {
    state.libFilters.date_to = e.target.value;
    await refreshBouts();
    render();
  });
  document.getElementById("lib-verify")?.addEventListener("change", async (e) => {
    state.libFilters.needs_verification = e.target.checked;
    await refreshBouts();
    render();
  });
  document.getElementById("btn-back-library")?.addEventListener("click", async () => {
    state.selectedBout = null;
    state.boutStatusMsg = null;
    await refreshBouts();
    render();
  });
  document.getElementById("btn-resync-bout")?.addEventListener("click", async () => {
    await apiJson(`/api/bouts/${encodeURIComponent(state.selectedBout.id)}/resynthesize-dossier`, {
      method: "POST",
    });
    state.editedBoutSinceSync = false;
    state.boutStatusMsg = "Living Opponent Dossier re-synthesized with latest touch edits!";
    await refreshCoreData();
    render();
  });

  const patchField = async (touchId, payload) => {
    const res = await apiJson(
      `/api/bouts/${encodeURIComponent(state.selectedBout.id)}/touches/${touchId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    state.selectedBout = res.bout;
    state.editedBoutSinceSync = true;
    state.boutStatusMsg = "Touch saved. Click 'Re-synthesize Opponent Dossier' to update scouting card.";
    await refreshBouts();
    render();
  };

  document.querySelectorAll("[data-touch-result]").forEach((sel) => {
    sel.addEventListener("change", () =>
      void patchField(Number(sel.getAttribute("data-touch-result")), { result: sel.value })
    );
  });
  document.querySelectorAll("[data-touch-errortype]").forEach((sel) => {
    sel.addEventListener("change", () =>
      void patchField(Number(sel.getAttribute("data-touch-errortype")), { error_type: sel.value })
    );
  });
  document.querySelectorAll("[data-touch-habit]").forEach((sel) => {
    sel.addEventListener("change", () =>
      void patchField(Number(sel.getAttribute("data-touch-habit")), { habit_tag: sel.value })
    );
  });
  document.querySelectorAll("[data-touch-verify]").forEach((chk) => {
    chk.addEventListener("change", () =>
      void patchField(Number(chk.getAttribute("data-touch-verify")), { needs_verification: chk.checked })
    );
  });
  document.querySelectorAll("[data-touch-summary]").forEach((inp) => {
    inp.addEventListener("blur", () => {
      const tid = Number(inp.getAttribute("data-touch-summary"));
      if (inp.value.trim()) void patchField(tid, { action_summary: inp.value.trim() });
    });
  });

  // Dashboard events
  document.getElementById("dash-fencer")?.addEventListener("change", async (e) => {
    state.dashFencer = e.target.value;
    await refreshDashboard();
    render();
  });
  document.querySelectorAll("[data-timeframe]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.dashTimeframe = btn.getAttribute("data-timeframe");
      await refreshDashboard();
      render();
    });
  });
  document.querySelectorAll("[data-habit-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.habitMode = btn.getAttribute("data-habit-mode");
      render();
    });
  });

  // Dossiers events
  document.getElementById("dossier-search")?.addEventListener("input", (e) => {
    state.dossierSearch = e.target.value;
    render();
  });
  document.querySelectorAll("[data-hand]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.dossierHand = btn.getAttribute("data-hand");
      render();
    });
  });
  document.getElementById("btn-back-opponents")?.addEventListener("click", () => {
    state.selectedOpponentCard = null;
    render();
  });
  document.getElementById("btn-refresh-card")?.addEventListener("click", async () => {
    const res = await apiJson(`/api/opponents/${state.selectedOpponentCard.opponent.id}/resynthesize`, {
      method: "POST",
    });
    state.selectedOpponentCard = res.scouting_card;
    await refreshCoreData();
    render();
  });
  document.getElementById("btn-copy-card")?.addEventListener("click", async () => {
    const c = state.selectedOpponentCard;
    if (!c) return;
    const lines = [
      `SCOUTING CARD: ${c.opponent.name} (${c.opponent.handedness}-Handed Foil)`,
      `H2H Record: ${c.opponent.record_label} across ${c.opponent.bouts_count} bout(s)`,
      "",
    ];
    if (c.dossier) {
      lines.push("PROFILE:", c.dossier.opponent_style_profile, "");
      lines.push("REMATCH GAME PLAN:");
      c.dossier.rematch_game_plan.forEach((q, i) => {
        lines.push(`${i + 1}. [${q.strip_zone}] ${q.cue_title} — ${q.execution_detail}`);
      });
      lines.push("", "WHAT WORKED PREVIOUSLY:");
      c.dossier.what_has_worked.forEach((w) => lines.push(`- ${w}`));
      lines.push("", "HOW THEY ADJUSTED:", c.dossier.evolution_and_adjustments);
      lines.push("", "TRAPS TO AVOID:");
      c.dossier.traps_to_avoid.forEach((t) => lines.push(`- ${t}`));
    }
    if (c.top_tendencies && c.top_tendencies.length > 0) {
      lines.push("", `TOP TENDENCIES: ${c.top_tendencies.map((t) => `${t.tag} (${t.count})`).join(", ")}`);
    }
    if (c.bouts && c.bouts.length > 0) {
      lines.push("", "LOGGED BOUTS:");
      c.bouts.forEach((b) =>
        lines.push(`- ${b.bout_date} | ${b.fencer_name} | ${b.tournament_event} (${b.final_score || `${b.touches_for}-${b.touches_against}`})`)
      );
    }
    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore clipboard restrictions
    }
    state.copiedCard = true;
    render();
  });
}

async function boot() {
  if (window.location.pathname === "/forbidden") {
    try {
      await apiJson("/api/auth/me");
    } catch (err) {
      state.forbiddenEmail = err.email || null;
    }
    state.authStatus = "forbidden";
    render();
    return;
  }

  try {
    state.user = await apiJson("/api/auth/me");
    state.authStatus = "authed";
    await refreshCoreData();
    render();
  } catch (err) {
    if (err.status === 403) {
      state.forbiddenEmail = err.email || null;
      state.authStatus = "forbidden";
    } else {
      state.authStatus = "unauth";
    }
    render();
  }
}

boot();
