export type StripZone =
  | "own_warning_box"
  | "own_half"
  | "middle"
  | "opponent_half"
  | "opponent_warning_box";

export type BoutPhase =
  | "off_the_line"
  | "own_march"
  | "defense_vs_march"
  | "pull_short_takeover"
  | "counterattack_aip"
  | "close_quarters";

export type TouchResult = "touch_for" | "touch_against" | "no_touch";
export type ErrorType = "none" | "tactical" | "execution";

export type HabitTag =
  | "none"
  | "high_panic_parry"
  | "collapsed_distance"
  | "passive_retreat"
  | "static_feet"
  | "predictable_tempo"
  | "counter_into_lunge"
  | "late_takeover"
  | "telegraphed_finish"
  | "missed_search"
  | "rushed_riposte"
  | "late_finish"
  | "positive_compact_parry_riposte"
  | "positive_controlled_march"
  | "positive_distance_pull"
  | "positive_fast_initiative"
  | "positive_aip_disruption";

export const STRIP_ZONES: { value: StripZone; label: string; shortLabel: string }[] = [
  { value: "own_warning_box", label: "Own Warning Box", shortLabel: "Own Box" },
  { value: "own_half", label: "Own Half", shortLabel: "Own Half" },
  { value: "middle", label: "Middle", shortLabel: "Middle" },
  { value: "opponent_half", label: "Opponent's Half", shortLabel: "Opp Half" },
  { value: "opponent_warning_box", label: "Opponent Warning Box", shortLabel: "Opp Box" },
];

export const BOUT_PHASES: { value: BoutPhase; label: string; description: string }[] = [
  {
    value: "off_the_line",
    label: "Off the Line",
    description: "Immediate action right after \"Fence!\"",
  },
  {
    value: "own_march",
    label: "Own March",
    description: "Pushing opponent back with right-of-way",
  },
  {
    value: "defense_vs_march",
    label: "Defense vs March",
    description: "Defending against opponent's forward march",
  },
  {
    value: "pull_short_takeover",
    label: "Pull Short / Takeover",
    description: "Drawing opponent short, then taking over",
  },
  {
    value: "counterattack_aip",
    label: "Counterattack / AiP",
    description: "Hitting into prep or counterattacking",
  },
  {
    value: "close_quarters",
    label: "Close Quarters",
    description: "Infighting and tight-distance exchanges",
  },
];

export type ActionType =
  | "direct_attack"
  | "compound_feint"
  | "beat_attack"
  | "parry_4_riposte"
  | "parry_6_riposte"
  | "circle_6_riposte"
  | "other_parry_riposte"
  | "attack_in_prep"
  | "counterattack"
  | "remise"
  | "other";

export type TargetLine =
  | "inside_chest"
  | "outside_chest"
  | "low_line"
  | "shoulder_flick"
  | "unknown";

export const ACTION_TYPE_OPTIONS: { value: ActionType; label: string }[] = [
  { value: "direct_attack", label: "Direct Attack" },
  { value: "compound_feint", label: "Compound / Feint" },
  { value: "beat_attack", label: "Beat Attack" },
  { value: "parry_4_riposte", label: "Parry 4 Riposte" },
  { value: "parry_6_riposte", label: "Parry 6 Riposte" },
  { value: "circle_6_riposte", label: "Circle 6 Riposte" },
  { value: "other_parry_riposte", label: "Other Parry-Riposte" },
  { value: "attack_in_prep", label: "Attack in Prep" },
  { value: "counterattack", label: "Counterattack" },
  { value: "remise", label: "Remise" },
  { value: "other", label: "Other" },
];

export const TARGET_LINE_OPTIONS: { value: TargetLine; label: string }[] = [
  { value: "inside_chest", label: "Inside Chest" },
  { value: "outside_chest", label: "Outside Chest" },
  { value: "low_line", label: "Low Line" },
  { value: "shoulder_flick", label: "Shoulder / Flick" },
  { value: "unknown", label: "Unknown" },
];

export const HABIT_TAG_OPTIONS: {
  value: HabitTag;
  label: string;
  description: string;
  kind: "neutral" | "error" | "positive";
}[] = [
  { value: "none", label: "None / Clean Touch", description: "Standard touch with no recurring habit noted.", kind: "neutral" },
  { value: "high_panic_parry", label: "High Panic Parry", description: "Reaching high above the chest to parry, leaving the lower target open.", kind: "error" },
  { value: "collapsed_distance", label: "Collapsed Distance", description: "Stepping in too close before finishing, getting jammed into infighting.", kind: "error" },
  { value: "passive_retreat", label: "Passive Retreat", description: "Backing up without threatening blade or space, giving away strip control.", kind: "error" },
  { value: "static_feet", label: "Static Feet", description: "Pausing flat-footed during an exchange instead of keeping active footwork.", kind: "error" },
  { value: "predictable_tempo", label: "Predictable Tempo", description: "Repeating the same rhythm off the line or on attack, making timing easy to read.", kind: "error" },
  { value: "counter_into_lunge", label: "Counter Into Lunge", description: "Throwing a late counterattack into an opponent's committed lunge with right-of-way.", kind: "error" },
  { value: "late_takeover", label: "Late Takeover", description: "Waiting too long to take back right-of-way after pulling the opponent short.", kind: "error" },
  { value: "telegraphed_finish", label: "Telegraphed Finish", description: "Pulling back the arm or signaling the final attack early so the opponent can parry.", kind: "error" },
  { value: "missed_search", label: "Missed Search", description: "Sweeping for the opponent's blade and missing, opening up a direct hit.", kind: "error" },
  { value: "rushed_riposte", label: "Rushed Riposte", description: "Hurrying the riposte off-balance after a good parry and missing target.", kind: "error" },
  { value: "late_finish", label: "Late Finish", description: "Holding the final extension too long on a march and losing right-of-way.", kind: "error" },
  { value: "positive_compact_parry_riposte", label: "Compact Parry-Riposte", description: "Tight, chest-height parry followed by a crisp, controlled riposte.", kind: "positive" },
  { value: "positive_controlled_march", label: "Controlled March", description: "Steady forward pressure keeping distance and finishing cleanly on time.", kind: "positive" },
  { value: "positive_distance_pull", label: "Distance Pull", description: "Drawing the opponent's attack short with footwork and taking over cleanly.", kind: "positive" },
  { value: "positive_fast_initiative", label: "Fast Initiative", description: "Winning right-of-way cleanly off the line with explosive, well-timed footwork.", kind: "positive" },
  { value: "positive_aip_disruption", label: "Attack-in-Prep Disruption", description: "Breaking up an opponent's withdrawn-arm march with a timely attack into preparation.", kind: "positive" },
];

export function getHabitDescription(value: string): string {
  const habit = HABIT_TAG_OPTIONS.find((h) => h.value === value);
  return habit?.description ?? "";
}

export function formatEnumLabel(value: string): string {
  const habit = HABIT_TAG_OPTIONS.find((h) => h.value === value);
  if (habit) return habit.label;
  const zone = STRIP_ZONES.find((z) => z.value === value);
  if (zone) return zone.label;
  const phase = BOUT_PHASES.find((p) => p.value === value);
  if (phase) return phase.label;
  const action = ACTION_TYPE_OPTIONS.find((a) => a.value === value);
  if (action) return action.label;
  const target = TARGET_LINE_OPTIONS.find((t) => t.value === value);
  if (target) return target.label;
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface AuthUser {
  email: string;
  name: string;
  picture: string;
  has_picker_scope: boolean;
  has_docs_scope?: boolean;
}

export interface Fencer {
  id: number;
  name: string;
  handedness: "Right" | "Left";
  weapon?: "Women's Foil" | "Men's Foil";
  club: string;
  age_categories: string;
  focus_areas: string;
  development_profile?: string;
  notes_doc_url?: string;
  notes_doc_synced_at?: string | null;
}

export interface FencerNote {
  id: number;
  fencer_id: number;
  source_type: string;
  source_label: string;
  extracted_notes: string;
  created_at: string;
}

export interface OpponentSummary {
  id: number;
  name: string;
  handedness: "Right" | "Left";
  has_dossier: boolean;
  fencer_name?: string;
  style_preview: string;
  dossier_updated_at: string | null;
  bouts_count: number;
  wins: number;
  losses: number;
  draws: number;
  record_label: string;
  pool_record_label?: string;
  de_record_label?: string;
  last_bout_date: string | null;
  last_tournament: string | null;
}

export interface BoutMetadataPayload {
  fencer_name: string;
  opponent_name: string;
  opponent_handedness: "Right" | "Left";
  fencer_side: "Auto" | "Left" | "Right";
  visual_identifier: string;
  tournament_event: string;
  final_score: string;
  score_progression?: string;
  bout_notes?: string;
  bout_date: string;
  replace_bout_id?: string;
}

export interface PickerSessionResponse {
  sessionId: string;
  pickerUri: string;
  autocloseUri: string;
  pollIntervalMs: number;
  timeoutInSec: number;
}

export interface PickerPollResponse {
  sessionId: string;
  mediaItemsSet: boolean;
  jobId: string | null;
  pollIntervalMs?: number;
  clipCount?: number;
}

export type JobStatus =
  | "downloading"
  | "downloaded"
  | "compressing"
  | "analyzing"
  | "updating_dossier"
  | "complete"
  | "failed";

export interface AnalysisJob {
  id: string;
  picker_session_id: string | null;
  user_email: string;
  status: JobStatus;
  status_detail: string;
  error_message: string | null;
  clip_count: number;
  metadata: BoutMetadataPayload;
  can_retry: boolean;
  bout_id: string | null;
  opponent_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface TouchRecord {
  id: number;
  bout_id: string;
  touch_order: number;
  period: number;
  clip_index?: number | null;
  timestamp: string;
  score_before: string | null;
  strip_zone: StripZone;
  phase: BoutPhase;
  result: TouchResult;
  error_type: ErrorType;
  habit_tag: HabitTag;
  action_type?: ActionType | null;
  target_line?: TargetLine | null;
  opp_tendency: string | null;
  action_summary: string;
  needs_verification: boolean;
  updated_at: string;
}

export interface BoutSummary {
  id: string;
  job_id: string | null;
  fencer_name: string;
  opponent_id: number;
  opponent_name: string;
  opponent_handedness: "Right" | "Left";
  fencer_side: "Auto" | "Left" | "Right";
  visual_identifier: string | null;
  tournament_event: string;
  final_score: string | null;
  bout_date: string;
  clip_filenames?: string[];
  video_clip_count?: number;
  bout_summary: string;
  touch_count: number;
  touches_for: number;
  touches_against: number;
  verification_count: number;
  tactical_touch_errors: number;
  execution_touch_errors: number;
  outcome: "W" | "L" | null;
  created_at: string;
  updated_at: string;
}

export interface BoutDetail extends BoutSummary {
  clip_filenames: string[];
  video_clip_count?: number;
  what_worked: string[];
  tactical_mistakes: string[];
  execution_errors: string[];
  opponent_adjustments: string[];
  key_turning_points: string[];
  for_next_time: string[];
  touches: TouchRecord[];
}

export interface DashboardMetrics {
  fencer_name: string;
  timeframe: "recent" | "7d" | "30d" | "90d" | "season" | "all";
  start_date: string | null;
  available_tournaments?: string[];
  resolved_tournament?: string | null;
  summary: {
    bouts_count: number;
    total_touches: number;
    touches_for: number;
    touches_against: number;
    touch_win_pct: number;
    needs_verification_count: number;
    top_error_habit: string | null;
    top_positive_habit: string | null;
  };
  habit_errors: {
    habit_tag: string;
    count: number;
    pct_of_touches_against: number;
  }[];
  positive_habits: {
    habit_tag: string;
    count: number;
    pct_of_touches_for: number;
  }[];
  top_error_tags: string[];
  habit_trend_series: {
    bout_id: string;
    bout_date: string;
    opponent_name: string;
    label: string;
    counts: Record<string, number>;
  }[];
  strip_zones: StripZoneStat[];
  phase_stats?: PhaseStat[];
  momentum_stats?: MomentumStats;
  error_type_totals: {
    tactical: number;
    execution: number;
    both: number;
    total: number;
    tactical_pct: number;
    execution_pct: number;
    both_pct: number;
  };
  error_ratio_series: {
    bout_id: string;
    bout_date: string;
    opponent_name: string;
    label: string;
    tactical: number;
    execution: number;
    both: number;
    tactical_pct: number;
    execution_pct: number;
    both_pct: number;
  }[];
}

export interface StripZoneStat {
  strip_zone: StripZone;
  touches_for: number;
  touches_against: number;
  total: number;
  win_pct: number;
}

export interface PhaseStat {
  phase: BoutPhase;
  touches_for: number;
  touches_against: number;
  total: number;
  win_pct: number;
}

export interface ScoreBucketStat {
  touches_for: number;
  touches_against: number;
  total: number;
  win_pct: number;
}

export interface DePeriodStat extends ScoreBucketStat {
  period: number;
  label: string;
}

export interface MomentumStats {
  opening_touch: ScoreBucketStat;
  ahead: ScoreBucketStat;
  tied: ScoreBucketStat;
  trailing: ScoreBucketStat;
  clutch: ScoreBucketStat;
  bounce_back_1: ScoreBucketStat;
  bounce_back_2_plus: ScoreBucketStat;
  de_periods: DePeriodStat[];
}

export interface RematchCue {
  cue_title: string;
  strip_zone: string;
  execution_detail: string;
}

export interface OpponentScoutingCard {
  opponent: {
    id: number;
    name: string;
    handedness: "Right" | "Left";
    fencer_name?: string;
    available_fencers?: string[];
    bouts_count: number;
    wins: number;
    losses: number;
    draws: number;
    record_label: string;
    pool_record_label?: string;
    de_record_label?: string;
    last_bout_date: string | null;
    last_tournament: string | null;
  };
  dossier: {
    opponent_id: number;
    fencer_name?: string;
    opponent_style_profile: string;
    evolution_and_adjustments: string;
    what_has_worked: string[];
    traps_to_avoid: string[];
    rematch_game_plan: RematchCue[];
    updated_at: string;
  } | null;
  top_tendencies: { tag: string; count: number }[];
  strip_zones?: StripZoneStat[];
  phase_stats?: PhaseStat[];
  momentum_stats?: MomentumStats;
  bouts: BoutSummary[];
}

export function parseOpponentName(fullName: string): {
  last: string;
  firstMiddle: string;
  display: string;
} {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    const single = parts[0] ?? fullName.trim();
    return { last: single, firstMiddle: "", display: single };
  }
  const last = parts[parts.length - 1];
  const firstMiddle = parts.slice(0, -1).join(" ");
  return { last, firstMiddle, display: `${last}, ${firstMiddle}` };
}

export interface UsageTotals {
  calls: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface UsageCallRecord {
  id: number;
  created_at: string;
  call_type: string;
  model: string;
  mode: string | null;
  fps: number | null;
  clips: number | null;
  label: string;
  input_tokens: number;
  thought_tokens: number;
  tool_use_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface UsageSummary {
  today: UsageTotals;
  this_month: UsageTotals;
  all_time: UsageTotals;
  recent_calls: UsageCallRecord[];
}

export interface AnalysisSettings {
  gemini_video_fps: number;
  gemini_model: "gemini-4-hydrogen" | "gemini-4-neon" | "gemini-4-carbon";
}

export interface PublicAppConfig {
  app_name: string;
  default_club: string;
  default_weapon: "Women's Foil" | "Men's Foil";
}

export interface FencerToggleOption {
  value: string;
  label: string;
}

export function buildFencerOptions(fencers: Fencer[]): FencerToggleOption[] {
  const source: Array<{ name: string }> =
    fencers.length > 0
      ? [...fencers].sort((a, b) => {
          if (a.name === "Natalie Kim" && b.name === "Rylie Kim") return -1;
          if (a.name === "Rylie Kim" && b.name === "Natalie Kim") return 1;
          return a.id - b.id;
        })
      : [{ name: "Natalie Kim" }, { name: "Rylie Kim" }];

  const firstNameCounts = new Map<string, number>();
  for (const f of source) {
    const first = f.name.trim().split(/\s+/)[0] || f.name;
    firstNameCounts.set(first.toLowerCase(), (firstNameCounts.get(first.toLowerCase()) ?? 0) + 1);
  }

  return source.map((f) => {
    const first = f.name.trim().split(/\s+/)[0] || f.name;
    const isUnique = (firstNameCounts.get(first.toLowerCase()) ?? 0) <= 1;
    return { value: f.name, label: isUnique ? first : f.name };
  });
}

export function sortOpponentsByLastName<T extends { name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const pa = parseOpponentName(a.name);
    const pb = parseOpponentName(b.name);
    const lastCmp = pa.last.localeCompare(pb.last, undefined, { sensitivity: "base" });
    if (lastCmp !== 0) return lastCmp;
    return pa.firstMiddle.localeCompare(pb.firstMiddle, undefined, { sensitivity: "base" });
  });
}

export function buildGooglePhotosSearchUrl(rawFilename: string): string {
  const cleaned = rawFilename.trim().replace(/^clip_\d+_/, "");
  return `https://photos.google.com/search/${encodeURIComponent(cleaned)}`;
}

export function parseTimestampToSeconds(timestamp: string): number {
  const cleaned = timestamp.trim();
  const parts = cleaned.split(":").map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

const PROSE_ENUM_REPLACEMENTS: Record<string, string> = {
  own_warning_box: "own warning box",
  own_half: "own half",
  opponent_half: "opponent's half",
  opponent_warning_box: "opponent's warning box",
  defending_half: "own half",
  attacking_half: "opponent's half",
  off_the_line: "off the line",
  own_march: "own march",
  defense_vs_march: "defense vs. march",
  pull_short_takeover: "pull-short takeover",
  counterattack_aip: "counterattack / attack-in-prep",
  close_quarters: "close quarters",
  high_panic_parry: "high panic parry",
  collapsed_distance: "collapsed distance",
  passive_retreat: "passive retreat",
  static_feet: "static feet",
  predictable_tempo: "predictable tempo",
  counter_into_lunge: "counterattack into lunge",
  late_takeover: "late takeover",
  telegraphed_finish: "telegraphed finish",
  missed_search: "missed search",
  rushed_riposte: "rushed riposte",
  late_finish: "late finish",
  positive_compact_parry_riposte: "compact parry-riposte",
  positive_controlled_march: "controlled march",
  positive_distance_pull: "distance pull",
  positive_fast_initiative: "fast initiative",
  positive_aip_disruption: "attack-in-prep disruption",
  direct_attack: "direct attack",
  compound_feint: "compound feint",
  beat_attack: "beat attack",
  parry_4_riposte: "parry-4 riposte",
  parry_6_riposte: "parry-6 riposte",
  circle_6_riposte: "circle-6 riposte",
  other_parry_riposte: "parry-riposte",
  attack_in_prep: "attack-in-prep",
  inside_chest: "inside chest",
  outside_chest: "outside chest",
  low_line: "low line",
  shoulder_flick: "shoulder flick",
  touch_for: "touch scored",
  touch_against: "touch received",
};

const PROSE_ENUM_REGEX = new RegExp(
  `\\b(${Object.keys(PROSE_ENUM_REPLACEMENTS).join("|")})\\b`,
  "gi"
);

export function cleanProseText(text: string): string {
  if (!text) return text;
  return text.replace(PROSE_ENUM_REGEX, (match) => {
    return PROSE_ENUM_REPLACEMENTS[match.toLowerCase()] ?? match;
  });
}
