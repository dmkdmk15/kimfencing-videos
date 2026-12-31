from __future__ import annotations

import base64
import json
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Optional, TypeVar

from backend.config import Settings
from backend.schemas import (
    BOUT_ANALYSIS_JSON_SCHEMA,
    FENCER_NOTES_SYNTHESIS_JSON_SCHEMA,
    OPPONENT_DOSSIER_JSON_SCHEMA,
    BoutAnalysisOutput,
    FencerProfileNotesSynthesisOutput,
    OpponentDossierOutput,
)

logger = logging.getLogger(__name__)
T = TypeVar("T")

TRANSIENT_RETRY_DELAYS = (10.0, 25.0, 45.0)

# Published Gemini API paid-tier pricing per 1M tokens: (input_usd, output_including_thinking_usd)
MODEL_PRICING_PER_1M: dict[str, tuple[float, float]] = {
    "gemini-4-hydrogen": (1.50, 7.50),
    "gemini-helium": (1.50, 7.50),
    "gemini-4-neon": (3.00, 15.00),
    "gemini-4-carbon": (4.00, 20.00),
    "gemini-3.8-flash": (0.75, 3.75),
}


def estimate_gemini_cost_usd(
    model: str,
    input_tokens: int,
    tool_use_tokens: int,
    thought_tokens: int,
    output_tokens: int,
) -> float:
    model_key = (model or "").strip().lower()
    input_rate, output_rate = MODEL_PRICING_PER_1M.get(model_key, (1.50, 7.50))
    cost = (
        (max(0, input_tokens) + max(0, tool_use_tokens)) * input_rate
        + (max(0, thought_tokens) + max(0, output_tokens)) * output_rate
    ) / 1_000_000.0
    return round(cost, 6)


def _log_interaction_usage(
    label: str,
    interaction: Any,
    on_usage: Optional[Callable[[dict[str, Any]], None]] = None,
    **context: Any,
) -> None:
    """Log and optionally persist Gemini interaction token usage & estimated USD cost."""
    usage = getattr(interaction, "usage", None)
    if usage is None:
        return

    def _get_int(field: str) -> int:
        raw = usage.get(field) if isinstance(usage, dict) else getattr(usage, field, None)
        try:
            return int(raw) if raw is not None else 0
        except (TypeError, ValueError):
            return 0

    input_tokens = _get_int("total_input_tokens")
    thought_tokens = _get_int("total_thought_tokens")
    tool_use_tokens = _get_int("total_tool_use_tokens")
    output_tokens = _get_int("total_output_tokens")
    total_tokens = _get_int("total_tokens") or (
        input_tokens + thought_tokens + tool_use_tokens + output_tokens
    )
    if total_tokens <= 0:
        return

    model_name = str(context.get("model") or "")
    est_cost = estimate_gemini_cost_usd(
        model=model_name,
        input_tokens=input_tokens,
        tool_use_tokens=tool_use_tokens,
        thought_tokens=thought_tokens,
        output_tokens=output_tokens,
    )

    ctx = ", ".join(f"{k}={v}" for k, v in context.items() if v is not None)
    logger.info(
        "Gemini usage [%s | %s]: input=%d, thought=%d, tool_use=%d, output=%d, total=%d, est_cost=$%.4f",
        label,
        ctx,
        input_tokens,
        thought_tokens,
        tool_use_tokens,
        output_tokens,
        total_tokens,
        est_cost,
    )

    if on_usage is not None:
        display_label = str(
            context.get("bout")
            or (
                f"{context['fencer']} vs. {context['opponent']}"
                if context.get("fencer") and context.get("opponent")
                else context.get("opponent") or ""
            )
        ).strip()
        try:
            on_usage(
                {
                    "call_type": label,
                    "model": model_name,
                    "mode": context.get("mode"),
                    "fps": context.get("fps"),
                    "clips": context.get("clips"),
                    "label": display_label,
                    "input_tokens": input_tokens,
                    "thought_tokens": thought_tokens,
                    "tool_use_tokens": tool_use_tokens,
                    "output_tokens": output_tokens,
                    "total_tokens": total_tokens,
                    "estimated_cost_usd": est_cost,
                }
            )
        except Exception:
            logger.warning("Failed to persist Gemini usage record", exc_info=True)


def _is_transient_gemini_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    if "402" in msg or "prepayment" in msg or "billing" in msg:
        return False
    return any(
        token in msg
        for token in (
            "503",
            "unavailable",
            "high demand",
            "spike",
            "overloaded",
            "429",
            "rate limit",
            "quota exceeded",
            "deadline exceeded",
            "504",
            "json_invalid",
            "eof while parsing",
            "unterminated string",
            "expecting value",
        )
    )


def _call_with_transient_retry(
    fn: Callable[[], T],
    *,
    label: str,
    on_status: Optional[Callable[[str], None]] = None,
    delays: tuple[float, ...] = TRANSIENT_RETRY_DELAYS,
) -> T:
    total_attempts = len(delays) + 1
    for attempt in range(total_attempts):
        try:
            return fn()
        except Exception as exc:
            if attempt >= len(delays) or not _is_transient_gemini_error(exc):
                raise
            wait_sec = delays[attempt]
            logger.warning(
                "Transient Gemini error during %s (attempt %d/%d): %s — retrying in %.0fs",
                label,
                attempt + 1,
                total_attempts,
                exc,
                wait_sec,
            )
            if on_status:
                on_status(
                    f"Gemini busy ({label}) — retrying in {int(wait_sec)}s (attempt {attempt + 2}/{total_attempts})..."
                )
            time.sleep(wait_sec)
            if on_status:
                on_status(f"Running {label} (attempt {attempt + 2}/{total_attempts})...")
    raise RuntimeError(f"Exhausted retries for {label}.")


FOIL_TERMINOLOGY_RULE = (
    "FOIL COACHING TERMINOLOGY: Write like an experienced foil coach—use precise, standard fencing terminology "
    "instead of vague descriptive phrases (e.g., use 'parry 4', 'parry 6', 'circle 6 (counter-sixte)', 'parry 1', "
    "'parry 7', 'parry 8', or 'compound parry 4-6' rather than generic phrases like 'chest-high parry'). "
    "Use authentic foil vocabulary wherever clearly observable: "
    "(1) Parries & defense: parry 4 (quarte), parry 6 (sixte), circle 6 (counter-sixte), parry 7 (septime), "
    "parry 8 (octave), parry 1 (prime), compound parry, direct riposte, compound riposte, counter-riposte, "
    "distance pull (pull short), closing the line; "
    "(2) Offense & bladework: straight lunge, advance-lunge, flèche, beat-attack, prise de fer / bind, "
    "feint-disengage, one-two, doublé, coupé, flick (shoulder/flank/back), march with absence of blade, "
    "broken-time finish, compound attack; "
    "(3) Second-intention & follow-ups: reprise, remise, redoublement, attack-in-preparation (AiP), "
    "stop-hit / counterattack with evasion or closing the line, point-in-line. "
    "ACCURACY GUARDRAIL: Only name a specific parry number (1/4/6/circle 6/7/8) or blade action when the hand "
    "position and blade line are clearly visible; if obscured by camera angle or speed, use the most accurate "
    "visible level (e.g., 'inside-line parry', 'outside-line parry', 'low-line parry') rather than guessing a "
    "wrong parry number."
)


DOSSIER_SYSTEM_PROMPT = (
    "You are an expert foil fencing coach maintaining a living opponent scouting report. "
    "Given the opponent's previous scouting report (if any), their chronological bout history, "
    "and the newly analyzed bout JSON, synthesize an updated, concise, phone-readable 1-page scouting report "
    "that tracks how the opponent has evolved, what has consistently worked against them, recurring traps to avoid, "
    "and 3-5 concrete rematch cues. "
    "FENCER-SPECIFIC TAILORING & SHARED-OPPONENT TRENDS: Each scouting report is tailored for a specific primary "
    "fencer (target_fencer_name), because opponents often adapt their tactics differently against different fencers. "
    "Prioritize target_fencer_name's own bouts for matchup-specific adjustments, H2H context, and rematch cues. "
    "If other_family_fencer_bouts are also provided for the same opponent, incorporate any consistent, "
    "fencer-independent opponent habits, favorite preparations, or defensive defaults observed in those bouts "
    "(briefly noting when an insight comes from another fencer's bout if helpful). "
    "CRITICAL RECENCY & TREND RULES: When synthesizing across multiple bouts, always weight more recent bouts "
    "more heavily than older bouts—your opponent_style_profile, traps_to_avoid, and rematch_game_plan must reflect "
    "how this opponent fences RIGHT NOW, not outdated habits from earlier bouts. In evolution_and_adjustments, "
    "explicitly flag any emerging trends, tactical shifts, or changes in approach/behavior between earlier and more "
    "recent bouts (e.g., new actions they added, adjustments after prior losses, shifts in tempo/distance/preparation, "
    "or old habits that have faded vs. intensified), citing bout dates or tournaments naturally. "
    "NATURAL COACHING PROSE ONLY: NEVER mention internal JSON field names, schema keys, or metadata labels "
    "(such as recency_rank, habit_tag, strip_zone, error_type, needs_verification, target_fencer_name, "
    "other_family_fencer_bouts, or any snake_case identifiers) in the report text—write strictly in clean, natural "
    "coaching language. "
    + FOIL_TERMINOLOGY_RULE
)


def _file_state_name(file_obj: Any) -> str:
    state = getattr(file_obj, "state", None)
    if state is None:
        return ""
    name = getattr(state, "name", None)
    return str(name if name is not None else state).upper()


class GeminiFencingService:
    """Google GenAI Interactions API + Files API wrapper for Women's Foil video analysis & dossiers."""

    def __init__(
        self,
        settings: Settings,
        client: Optional[Any] = None,
        file_poll_interval: float = 3.0,
        on_usage: Optional[Callable[[dict[str, Any]], None]] = None,
    ) -> None:
        self.settings = settings
        self._client = client
        self.file_poll_interval = file_poll_interval
        self._on_usage = on_usage

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        if not self.settings.gemini_api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured.")
        from google import genai  # type: ignore

        self._client = genai.Client(api_key=self.settings.gemini_api_key)
        return self._client

    def build_bout_system_prompt(
        self,
        *,
        metadata: dict[str, Any],
    ) -> str:
        fencer_name = metadata["fencer_name"]
        side = (metadata.get("fencer_side") or "Auto").strip()
        is_auto_side = side.lower() == "auto" or not side
        visual_id = (metadata.get("visual_identifier") or "").strip() or (
            "name typically printed on the back of their lamé and/or the side of their mask; camera is often positioned behind our fencer"
        )
        opponent_name = metadata["opponent_name"]
        opp_hand = metadata.get("opponent_handedness", "Right")
        scores = (metadata.get("final_score") or "").strip() or "Not provided"
        progression = (metadata.get("score_progression") or "").strip()
        bout_notes = (metadata.get("bout_notes") or "").strip()
        notes_instruction = (
            f"USER BOUT NOTES (HIGH-PRIORITY CONTEXT): {bout_notes}. "
            f"Follow these notes closely when mapping touches, penalties, annulments, or camera gaps. "
            if bout_notes
            else ""
        )
        progression_instruction = (
            f"USER-LOGGED SCORE PROGRESSION ({fencer_name}'s score first): {progression}. "
            f"Treat this progression as a STRONG signal for mapping touches 1-to-1 (total touch count, score_before, "
            f"and result = touch_for when {fencer_name}'s score increments or touch_against when {opponent_name}'s score "
            f"increments). Whenever the scoring box light or referee hand signal is unclear, rely on this progression. "
            f"However, allow for occasional human logging typos: if unmistakable visual/audio evidence (e.g., a clearly "
            f"visible scoring box light and referee call) directly contradicts a logged touch, note the discrepancy "
            f"briefly in action_summary and set needs_verification: true. "
            if progression
            else ""
        )
        side_context = (
            f"({visual_id}; starting side not pre-specified — auto-identify from video)"
            if is_auto_side
            else f"(user-indicated starting side: {side}, {visual_id})"
        )
        fencer_id_rule = (
            f"FENCER IDENTIFICATION (AUTO-DETECT SILENTLY): Determine which fencer is {fencer_name} automatically using "
            f"(1) the last name printed on the back of the lamé AND/OR on the side or back of the mask, "
            f"(2) camera perspective (family videos are typically filmed from behind {fencer_name}), "
            f"(3) handedness (compare {fencer_name}'s handedness against {opponent_name}'s {opp_hand}-handedness), "
            f"and (4) the scoring box lights / provided final score and score progression. Do NOT mention or explain how "
            f"you identified {fencer_name} (no boilerplate like 'confirmed on the Right side with KIM on her lamé' or "
            f"'matching the camera angle') in bout_summary—keep bout_summary 100% focused on fencing tactics and execution. "
            f"ONLY mention fencer identification if you are genuinely unsure which fencer is {fencer_name} after checking "
            f"all cues, in which case briefly ask the user to confirm at the start of bout_summary and set "
            f"needs_verification: true on ambiguous touches. "
            if is_auto_side
            else (
                f"FENCER IDENTIFICATION (SOFT SIDE HINT — SILENT): Treat the user-entered starting side ({side}) as a SOFT signal, "
                f"not a hard rule—users occasionally mis-enter Left vs. Right. Cross-check stronger visual and contextual "
                f"signals silently: (1) last name on the back of the lamé AND/OR on the side or back of the mask, "
                f"(2) camera perspective (typically behind {fencer_name}), (3) handedness, and (4) scoring box / provided scores. "
                f"If visual evidence clearly contradicts the entered side, follow the visual evidence silently without writing "
                f"identification boilerplate in bout_summary—only mention side identification if you are genuinely unsure which "
                f"fencer is {fencer_name}. "
            )
        )
        return (
            f"You are an expert foil fencing tactical analyst. Analyze both the visual action AND the audio track "
            f"of the uploaded bout video(s) for {fencer_name} {side_context} against "
            f"{opponent_name} ({opp_hand}-handed). Final/period scores provided: {scores}. "
            f"{progression_instruction}"
            f"{notes_instruction}"
            f"FOREGROUND STRIP FOCUS (IGNORE BACKGROUND BOUTS): Tournament venues have adjacent strips side-by-side. "
            f"ALWAYS lock strictly onto the TWO FENCERS ON THE FOREGROUND STRIP (closest to the camera / primary subject "
            f"of the video), along with THEIR referee and THEIR scoring machine/scoreboard. Completely ignore any other "
            f"bouts visible in the background or on neighboring strips—NEVER log touches, actions, scoring-box lights, "
            f"buzzers, or referee calls from a background bout. "
            f"TOUCH DETECTION & ATTRIBUTION (SYNTHESIZE ALL CLUES): Do NOT rely on the scoring box lights alone. "
            f"IMPORTANT ON LIGHT COLORS: On a fencing scoring machine, the RED light always belongs to the Left fencer "
            f"and the GREEN light always belongs to the Right fencer—light color is fixed to strip side, NOT to win/loss. "
            f"Always set result = touch_for strictly when {fencer_name} is awarded the point (even if {fencer_name} is on "
            f"the Left / RED-light side) and result = touch_against strictly when {opponent_name} is awarded the point "
            f"(even if {opponent_name} is on the Right / GREEN-light side). "
            f"Combine every available visual and audio clue to confirm whether a valid point was awarded and to whom: "
            f"(1) scoring box lights (colored on-target vs. white off-target), "
            f"(2) referee arm motions—specifically which side the referee raises their arm toward at the END of their "
            f"hand-signal phrase to award the touch (vs. hands crossing/neutral for simultaneous or off-target), "
            f"(3) ANNULLED TOUCHES & CARDS: NEVER log a touch when no point was awarded—even if a single colored light "
            f"turned on—such as when the referee issues a yellow card, annuls the hit (covering target, turning, corps-a-corps, "
            f"halt before hit), or the scoreboard does not increment. Conversely, DO log red-card penalty touches where a "
            f"point is awarded without a blade hit (note the penalty card in action_summary), "
            f"(4) audio narration—referee verbal calls/score announcements, scoring-box buzzers, and filmer narration, "
            f"(5) en-garde start-line resets—in foil, off-target and simultaneous halts restart in place on the strip, whereas "
            f"fencers walking back and lining up at the two en-garde start lines is a STRONG signal a point was awarded "
            f"(aside from the opening en-garde of a period), and "
            f"(6) the provided final/period scores and score progression. "
            f"FILMER AUDIO CUES (GROUND TRUTH): The parent/filmer frequently narrates live calls and scores on the audio track. "
            f"Treat clear filmer audio cues as authoritative ground truth (second only to a clearly visible settled scoreboard): "
            f"(a) Period & clip starts—e.g. 'Period 2, 4 to 2' or 'Period 3, 8-6': use this to anchor the exact bout period "
            f"(1, 2, 3, or 4 for Priority) and running score even when a period is split across multiple clips; "
            f"(b) Point attribution—e.g. 'Point {fencer_name.split()[0]}, 3-2', 'Point opponent, 3-3', or side-based calls "
            f"like 'Point on the left' / 'Point on the right' (or 'Point left' / 'Point right'): map left/right calls to "
            f"whichever fencer is currently on the Left or Right side of the foreground strip (note that the filmer ALWAYS "
            f"says {fencer_name}'s score FIRST whenever announcing a score, regardless of Left/Right strip side), and use "
            f"these calls to confirm touch_for vs. touch_against, the exact score_before/score_after, and which fencer is "
            f"{fencer_name}; "
            f"(c) Annulled / no-touch calls—e.g. 'No touch, yellow card', 'No touch, off target', 'No touch, simultaneous', "
            f"or 'No touch': NEVER log that exchange as a scoring touch even if a colored light appeared on the scoring machine; "
            f"(d) Non-blade points—e.g. 'Off the back line' (rear-line penalty) or 'Red card' (penalty touch): DO log the valid "
            f"point awarded even with no blade contact or scoring-box light, noting the reason in action_summary. "
            f"REAR-LINE PENALTY (OFF THE END OF THE STRIP — NO BLADE TOUCH): In foil, if a retreating fencer crosses "
            f"their own rear limit (back end line) with both feet, the referee halts and awards a valid point to the "
            f"pressing fencer EVEN WITH NO SCORING-BOX LIGHT AND NO BLADE CONTACT. Recognize and log these points "
            f"whenever the scoreboard/referee/en-garde reset confirms a point for backing off the end of the strip: "
            f"set strip_zone to opponent_warning_box (for touch_for) or own_warning_box (for touch_against), "
            f"action_type to other, target_line to unknown, error_type to none (touch_for) or tactical (touch_against), "
            f"habit_tag to controlled_march (touch_for) or passive_retreat (touch_against), and note clearly in "
            f"action_summary that the point was awarded for stepping off the rear end line. "
            f"BACKWARD ANCHORING & SCOREBOARD PRIORITY (HANDLE REPLAYS, ADJUSTMENTS, AND OFF-TARGETS): "
            f"1) VISIBLE SCOREBOARD TAKES HIGHEST PRIORITY: Whenever the scoring machine's scoreboard is visible, "
            f"the settled scoreboard score (after any video replay review, annulment, or referee score adjustment, "
            f"once fencing resumes) is the #1 authoritative ground truth for whether a point was awarded and to whom. "
            f"If an initial call is annulled or overturned on video replay (scoreboard reverts or flips to the other fencer), "
            f"NEVER log the annulled/overturned point—log ONLY the final official touch reflected on the settled scoreboard "
            f"(tracing back to the actual fencing phrase before the replay review, not the wait during review). "
            f"2) FALLBACK BOUNDARIES (when scoreboard is not visible): Locate the point-awarding boundary via the referee's "
            f"final arm raise, narrated score, or fencers walking back to the two center en-garde lines (or shaking hands on the final touch). "
            f"3) TRACE BACKWARD ONLY TO THE FINAL SCORING PHRASE: From that point boundary, trace backward ONLY to the single "
            f"immediate fencing phrase that produced the point. Discard any earlier halts in the same point sequence where "
            f"fencers restarted in place on the strip (off-target or simultaneous)—NEVER use an earlier off-target halt's "
            f"timestamp, strip_zone, phase, habit_tag, or action_type. Set timestamp to the exact moment that final valid "
            f"scoring touch lands, and classify all fields strictly from that final phrase. "
            f"4) GROUND-TRUTH CHECKPOINTS & NON-COMPOUNDING RE-ANCHORING: Treat the user-provided final score, period-end "
            f"scores (P1, P2, P3, PRIO), and score progression—alongside the visible settled scoreboard—as authoritative "
            f"ground-truth checkpoints. "
            f"(a) RE-ANCHOR INDEPENDENTLY AT EVERY TOUCH & PERIOD BOUNDARY: Never let a missed or unfilmed touch cascade "
            f"into later touches. Read score_before independently from the visible scoreboard, narrated score, or user "
            f"progression, and verify each period independently against its cumulative period-end score (so P2 starts at "
            f"P1's true end score and P3 starts at P2's true end score, even if an earlier period missed a touch). "
            f"(b) ISOLATE GAPS—NEVER SHIFT OR PAD WITH OFF-TARGETS: If the scoreboard or period checkpoint proves a point "
            f"occurred that was missed on camera (e.g., camera cut between clips jumping 2-3 to 2-4), DO NOT shift later "
            f"touches off by 1 and DO NOT log an off-target/simultaneous halt to pad the count. Instead, jump score_before "
            f"directly to the true score (2-4) on the next visible touch, briefly note the unfilmed/missed touch in that "
            f"touch's action_summary, and set needs_verification: true only on that boundary touch. "
            f"(c) FULL RECONCILIATION WHEN ALL TOUCHES ARE FILMED: Whenever all touches are present on video, verify that "
            f"logged touches[] (plus any explicitly noted camera-gap jumps) reconcile to the exact final score and period "
            f"scores, and keep bout_summary, key_turning_points, and touches[] 100% mathematically consistent. "
            f"{fencer_id_rule}"
            f"Log every scoring touch (and major tactical turning points). "
            f"Use ONLY the allowed enum values for strip_zone, phase, error_type, habit_tag, action_type, and target_line. "
            f"For every touch, also tag action_type (the scoring fencer's primary blade action/finish, e.g. direct_attack, compound_feint, beat_attack, parry_4_riposte, parry_6_riposte, circle_6_riposte, other_parry_riposte, attack_in_prep, counterattack, remise, other) "
            f"and target_line (where the valid touch landed on the lamé: inside_chest, outside_chest, low_line, shoulder_flick, or unknown if obscured). "
            f"STRIP ZONE GEOMETRY (STRICTLY PHYSICAL LOCATION ON THE 14m STRIP — NEVER INFER FROM WHO SCORED OR WHO ATTACKED): "
            f"First identify which end of the strip belongs to {fencer_name} (Left or Right on screen) from the en-garde positions. "
            f"For EVERY touch, classify strip_zone solely by the physical midpoint between the two fencers relative to the strip floor lines at the moment of the touch "
            f"(with one warning-box rule: if the retreating fencer is inside their 2m warning box, use that warning box). "
            f"A touch received by {fencer_name} in the middle or on {opponent_name}'s half MUST be classified as middle or opponent_half — NEVER default touches received to own_half. "
            f"(1) own_warning_box = {fencer_name} is inside {fencer_name}'s own 2m warning box at the back line; "
            f"(2) own_half = midpoint is on {fencer_name}'s half between {fencer_name}'s en-garde line and {fencer_name}'s 2m warning line; "
            f"(3) middle = midpoint is in the center 4m between the two en-garde lines (2m on either side of the center line); "
            f"(4) opponent_half = midpoint is on {opponent_name}'s half between {opponent_name}'s en-garde line and {opponent_name}'s 2m warning line; "
            f"(5) opponent_warning_box = {opponent_name} is inside {opponent_name}'s 2m warning box at the back line. "
            f"Separate tactical mistakes (wrong plan/zone/tempo) from execution errors (right read, missed finish/distance/parry)—"
            f"classify every error touch strictly as either tactical OR execution based on the primary root cause (never both). "
            f"Factor in audible strip-side coaching (e.g., coach affirmations that an action was the right idea, tactical cues between touches) "
            f"and referee verbal calls/buzzers to confirm right-of-way and identify cases where {fencer_name} made the right tactical read "
            f"or where the referee may have missed a call (note disputed/borderline ref calls in action_summary rather than blaming tactics). "
            f"PRIORITY OVERTIME (PRIO): If a DE bout goes to a 1-minute sudden-death Priority round after Period 3, log any touch(es) "
            f"from that overtime period with period: 4, and explicitly evaluate what worked or broke down under sudden-death priority pressure "
            f"(tempo control, distance management, nerves, protecting vs. forcing initiative) in bout_summary, what_worked, tactical_mistakes, "
            f"execution_errors, and for_next_time. "
            f"MINIMIZE VERIFICATION FLAGS: Actively use all six contextual clues above to resolve who scored each touch so "
            f"needs_verification: true is kept to a minimum. Only set needs_verification: true as a last resort when multiple "
            f"clues are obscured/missing or directly contradict each other and you still cannot determine the scorer or action. "
            f"{FOIL_TERMINOLOGY_RULE}"
        )

    @staticmethod
    def format_rematch_context(
        existing_dossier: Optional[dict[str, Any]],
        opponent_name: str = "Opponent",
    ) -> str:
        if not existing_dossier:
            return ""

        def _clean_items(raw: Any, limit: int) -> list[str]:
            if not isinstance(raw, list):
                return []
            cleaned: list[str] = []
            for item in raw:
                if isinstance(item, dict):
                    title = str(item.get("cue_title") or "").strip()
                    detail = str(item.get("execution_detail") or "").strip()
                    text = f"{title}: {detail}" if (title and detail) else (title or detail)
                else:
                    text = str(item).strip()
                if text:
                    cleaned.append(text)
                if len(cleaned) >= limit:
                    break
            return cleaned

        style_profile = str(existing_dossier.get("opponent_style_profile") or "").strip()
        game_plan = _clean_items(existing_dossier.get("rematch_game_plan"), 3)
        traps = _clean_items(existing_dossier.get("traps_to_avoid"), 3)

        if not (style_profile or game_plan or traps):
            return ""

        lines = [f"\nREMATCH CONTEXT (PRIOR SCOUTING REPORT vs. {opponent_name}):"]
        if style_profile:
            lines.append(f"- Known Style: {style_profile}")
        if game_plan:
            lines.append(f"- Prior Rematch Game Plan: {' | '.join(game_plan)}")
        if traps:
            lines.append(f"- Known Traps to Avoid: {' | '.join(traps)}")
        lines.append(
            "Evaluate this bout against the prior scouting report: note in bout_summary, what_worked, "
            "tactical_mistakes, opponent_adjustments, and for_next_time whether our fencer executed the "
            "rematch game plan, whether old traps recurred, and how the opponent adapted."
        )
        return "\n".join(lines)

    def analyze_bout_videos(
        self,
        *,
        clip_paths: list[Path],
        metadata: dict[str, Any],
        fencer_profile: Optional[dict[str, Any]] = None,
        existing_dossier: Optional[dict[str, Any]] = None,
        on_status: Optional[Callable[[str], None]] = None,
    ) -> BoutAnalysisOutput:
        if not clip_paths:
            raise ValueError("No compressed video clips provided for Gemini analysis.")

        client = self._get_client()
        total = len(clip_paths)
        uploaded_slots: list[Optional[Any]] = [None] * total
        try:
            def _upload_and_wait(idx: int, clip_path: Path) -> Any:
                uploaded = client.files.upload(file=str(clip_path))
                uploaded_slots[idx] = uploaded

                deadline = time.monotonic() + 600.0
                while _file_state_name(uploaded) != "ACTIVE":
                    state_name = _file_state_name(uploaded)
                    if state_name == "FAILED":
                        raise RuntimeError(f"Gemini Files API processing failed for {clip_path.name}.")
                    if time.monotonic() > deadline:
                        raise TimeoutError(
                            f"Timed out waiting for Gemini Files API ACTIVE state on {clip_path.name}."
                        )
                    time.sleep(self.file_poll_interval)
                    uploaded = client.files.get(name=uploaded.name)
                    uploaded_slots[idx] = uploaded
                return uploaded

            if total == 1:
                if on_status:
                    on_status("Uploading clip 1 of 1 to Gemini...")
                _upload_and_wait(0, clip_paths[0])
            else:
                if on_status:
                    on_status(f"Uploading {total} clips to Gemini in parallel...")
                with ThreadPoolExecutor(max_workers=min(3, total)) as pool:
                    futures = [
                        pool.submit(_upload_and_wait, idx, clip_path)
                        for idx, clip_path in enumerate(clip_paths)
                    ]
                    for fut in futures:
                        fut.result()

            uploaded_files = [f for f in uploaded_slots if f is not None]

            cfg_mode = (getattr(self.settings, "gemini_video_mode", "static") or "static").strip().lower()
            is_pool_bout = bool(
                re.search(r"\bpools?\b", str(metadata.get("tournament_event") or ""), re.IGNORECASE)
            )
            if cfg_mode == "agentic":
                video_mode = "agentic"
            elif cfg_mode == "auto":
                video_mode = "agentic" if (total > 1 or not is_pool_bout) else "static"
            else:
                video_mode = "static"

            input_parts: list[dict[str, Any]] = []
            for idx, (clip_path, remote_file) in enumerate(zip(clip_paths, uploaded_files), start=1):
                input_parts.append(
                    {
                        "type": "text",
                        "text": f"Clip {idx} of {total} ({clip_path.name}) in chronological order:",
                    }
                )
                video_part: dict[str, Any] = {
                    "type": "video",
                    "uri": remote_file.uri,
                    "mime_type": getattr(remote_file, "mime_type", None) or "video/mp4",
                }
                if video_mode == "agentic":
                    video_part["processing"] = "agentic"
                else:
                    video_part["processing"] = {
                        "type": "static",
                        "fps": self.settings.gemini_video_fps,
                    }
                input_parts.append(video_part)

            weapon_label = (fencer_profile.get("weapon") if fencer_profile else None) or "Foil"
            focus_context = ""
            if fencer_profile:
                focus_parts: list[str] = []
                if (fencer_profile.get("focus_areas") or "").strip():
                    focus_parts.append(f"Current Focus Areas: {fencer_profile['focus_areas'].strip()}")
                if (fencer_profile.get("development_profile") or "").strip():
                    focus_parts.append(
                        f"Long-Term Development Profile & Coach/Lesson Notes:\n{fencer_profile['development_profile'].strip()}"
                    )
                if focus_parts:
                    focus_context = (
                        f"\nPrimary fencer context ({fencer_profile['name']}, "
                        f"{fencer_profile.get('age_categories') or weapon_label}):\n"
                        + "\n".join(focus_parts)
                    )
            rematch_context = self.format_rematch_context(
                existing_dossier,
                opponent_name=str(metadata.get("opponent_name") or "Opponent"),
            )

            input_parts.append(
                {
                    "type": "text",
                    "text": (
                        f"Weapon & Ruleset: {weapon_label} under USA Fencing right-of-way rules.\n"
                        f"Tournament / Round: {metadata.get('tournament_event', 'Tournament Bout')}\n"
                        f"Bout Date: {metadata.get('bout_date', '')}\n"
                        f"Fencer Side at Start: {metadata.get('fencer_side') or 'Auto'} | "
                        f"Visual Identifier: {metadata.get('visual_identifier') or 'N/A'}\n"
                        f"Opponent: {metadata.get('opponent_name')} ({metadata.get('opponent_handedness', 'Right')}-handed)\n"
                        f"Provided Score / Periods: {metadata.get('final_score') or 'N/A'}\n"
                        f"Provided Touch-by-Touch Score Progression ({metadata.get('fencer_name')}'s score first): "
                        f"{(metadata.get('score_progression') or '').strip() or 'Not provided'}\n"
                        f"User Bout Notes: {(metadata.get('bout_notes') or '').strip() or 'None'}"
                        f"{focus_context}"
                        f"{rematch_context}\n\n"
                        "Instructions: Analyze both the video and audio track of all uploaded clips sequentially "
                        "(including referee calls, scoring-box buzzers, and audible strip-side coach affirmations or cues). "
                        "IMPORTANT ON CLIPS VS. PERIODS: Uploaded clips (Clip 1..Clip N) do NOT always map 1-to-1 to bout periods—"
                        "a single period may be split across two clips due to a filming break (e.g., Clip 2 and Clip 3 both being Period 2, "
                        "with Clip 4 being Period 3). Never invent a Period 4 unless it is truly Priority/overtime. "
                        "Always use audio narration (the filmer or referee typically announces the period and score at the start of a new period), "
                        "the provided score progression / period scores, and 1-minute break transitions to assign each touch's true bout period "
                        "(1, 2, 3, or 4 for Priority), AND set clip_index (1..N) to the exact uploaded clip where that touch occurred, "
                        "with timestamp as MM:SS within that clip. "
                        "Log every scoring touch with period, clip_index, MM:SS timestamp, strip_zone, phase, "
                        "result, error_type, habit_tag, opp_tendency, action_summary, and needs_verification. "
                        "If coach audio or visual evidence indicates our fencer had the right tactical read or the referee "
                        "may have missed a call, note that in action_summary and avoid misclassifying it as a tactical mistake. "
                        "Also include 1-5 key_turning_points (major tactical shifts or momentum swings with timestamps) "
                        "and 3-5 for_next_time rematch adjustments written directly to our fencer in "
                        "'Actionable Cue Title: specific tactical and execution detail referencing timestamps' format. "
                        "Keep each touch's action_summary crisp and concise (1-2 short sentences) so full multi-period DE "
                        "bouts stay compact and never truncate. "
                        "PLAIN ENGLISH IN PROSE: NEVER write internal snake_case schema tokens (such as opponent_half, "
                        "own_warning_box, passive_retreat, off_the_line, or high_panic_parry) inside free-text prose fields "
                        "(bout_summary, what_worked, tactical_mistakes, execution_errors, opponent_adjustments, for_next_time, "
                        "key_turning_points, or action_summary)—always use natural fencing English (e.g., 'the opponent's half', "
                        "'your warning box', 'passive retreat', 'off the line')."
                    ),
                }
            )

            if on_status:
                mode_label = "agentic" if video_mode == "agentic" else f"{self.settings.gemini_video_fps:g}fps"
                on_status(f"Analyzing {total} clip(s) ({mode_label})...")

            bout_label = f"{metadata.get('fencer_name', '')} vs. {metadata.get('opponent_name', '')}".strip()

            def _run_and_parse_bout() -> BoutAnalysisOutput:
                create_kwargs: dict[str, Any] = {
                    "model": self.settings.gemini_model,
                    "system_instruction": self.build_bout_system_prompt(metadata=metadata),
                    "input": input_parts,
                    "response_format": {
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": BOUT_ANALYSIS_JSON_SCHEMA,
                    },
                    "generation_config": {"max_output_tokens": 65536},
                }
                if video_mode == "agentic":
                    create_kwargs["background"] = True
                interaction = client.interactions.create(**create_kwargs)
                if video_mode == "agentic":
                    deadline = time.monotonic() + 1800.0
                    while getattr(interaction, "status", None) == "in_progress":
                        if time.monotonic() > deadline:
                            raise TimeoutError("Timed out waiting for Gemini agentic video analysis.")
                        time.sleep(5.0)
                        interaction = client.interactions.get(interaction.id)
                    final_status = getattr(interaction, "status", None)
                    if final_status in ("failed", "cancelled"):
                        raise RuntimeError(f"Gemini agentic video analysis ended with status={final_status}.")
                _log_interaction_usage(
                    "bout_analysis",
                    interaction,
                    on_usage=self._on_usage,
                    model=self.settings.gemini_model,
                    mode=video_mode,
                    fps=self.settings.gemini_video_fps if video_mode == "static" else None,
                    clips=total,
                    bout=bout_label,
                )
                output_text = getattr(interaction, "output_text", None)
                if not output_text:
                    raise RuntimeError("Gemini returned an empty response for bout video analysis.")
                return BoutAnalysisOutput.model_validate_json(output_text)

            return _call_with_transient_retry(
                _run_and_parse_bout,
                label="video analysis",
                on_status=on_status,
            )
        finally:
            for remote_file in uploaded_slots:
                file_name = getattr(remote_file, "name", None) if remote_file is not None else None
                if file_name:
                    try:
                        client.files.delete(name=file_name)
                    except Exception:
                        pass

    def synthesize_opponent_dossier(
        self,
        *,
        opponent: dict[str, Any],
        existing_dossier: Optional[dict[str, Any]],
        latest_bout: dict[str, Any],
        all_bouts_summary: list[dict[str, Any]],
        top_tendencies: list[dict[str, Any]],
        target_fencer_name: Optional[str] = None,
        other_fencer_bouts_summary: Optional[list[dict[str, Any]]] = None,
        on_status: Optional[Callable[[str], None]] = None,
    ) -> OpponentDossierOutput:
        client = self._get_client()

        previous_dossier_payload: Any = (
            {
                "opponent_style_profile": existing_dossier["opponent_style_profile"],
                "evolution_and_adjustments": existing_dossier["evolution_and_adjustments"],
                "what_has_worked": existing_dossier["what_has_worked"],
                "traps_to_avoid": existing_dossier["traps_to_avoid"],
                "rematch_game_plan": existing_dossier["rematch_game_plan"],
                "updated_at": existing_dossier["updated_at"],
            }
            if existing_dossier
            else None
        )

        fencer_label = (target_fencer_name or latest_bout.get("fencer_name") or "").strip()
        other_bouts = other_fencer_bouts_summary or []

        prompt_payload: dict[str, Any] = {
            "target_fencer_name": fencer_label or "All",
            "opponent_profile": {
                "name": opponent["name"],
                "handedness": opponent["handedness"],
                "h2h_record": opponent.get("record_label", "0-0"),
                "bouts_logged": opponent.get("bouts_count", len(all_bouts_summary)),
                "recurring_tendency_tags": top_tendencies,
            },
            "previous_scouting_report": previous_dossier_payload,
            "bouts_history_chronological": [
                {
                    "bout_date": b["bout_date"],
                    "fencer_name": b["fencer_name"],
                    "tournament_event": b["tournament_event"],
                    "final_score": b["final_score"],
                    "touches_for": b["touches_for"],
                    "touches_against": b["touches_against"],
                    "outcome": b.get("outcome"),
                    "bout_summary": b.get("bout_summary", ""),
                }
                for b in reversed(all_bouts_summary)
            ],
            "latest_bout_full_analysis": {
                "bout_date": latest_bout["bout_date"],
                "fencer_name": latest_bout["fencer_name"],
                "tournament_event": latest_bout["tournament_event"],
                "final_score": latest_bout["final_score"],
                "fencer_side": latest_bout["fencer_side"],
                "bout_summary": latest_bout["bout_summary"],
                "what_worked": latest_bout["what_worked"],
                "tactical_mistakes": latest_bout["tactical_mistakes"],
                "execution_errors": latest_bout["execution_errors"],
                "opponent_adjustments": latest_bout["opponent_adjustments"],
                "touches": [
                    {
                        "period": t["period"],
                        "timestamp": t["timestamp"],
                        "score_before": t["score_before"],
                        "strip_zone": t["strip_zone"],
                        "phase": t["phase"],
                        "result": t["result"],
                        "error_type": t["error_type"],
                        "habit_tag": t["habit_tag"],
                        "action_type": t.get("action_type"),
                        "target_line": t.get("target_line"),
                        "opp_tendency": t["opp_tendency"],
                        "action_summary": t["action_summary"],
                        "needs_verification": t["needs_verification"],
                    }
                    for t in latest_bout.get("touches", [])
                ],
            },
        }
        if other_bouts:
            prompt_payload["other_family_fencer_bouts"] = [
                {
                    "bout_date": b["bout_date"],
                    "fencer_name": b["fencer_name"],
                    "tournament_event": b["tournament_event"],
                    "final_score": b["final_score"],
                    "outcome": b.get("outcome"),
                    "bout_summary": b.get("bout_summary", ""),
                }
                for b in reversed(other_bouts)
            ]

        prompt_text = (
            f"Synthesize an updated 1-page living opponent scouting report"
            f"{f' tailored for {fencer_label}' if fencer_label else ''} from the JSON below. "
            "Weight the most recent bouts (especially the latest bout) more heavily when describing current style "
            "and rematch cues, and explicitly call out behavioral trends, adaptations, or changes in approach across "
            "bouts over time. Write in natural coaching prose without referencing any JSON keys or internal field names.\n\n"
            + json.dumps(prompt_payload, indent=2)
        )

        def _run_and_parse_dossier() -> OpponentDossierOutput:
            interaction = client.interactions.create(
                model=self.settings.gemini_model,
                system_instruction=DOSSIER_SYSTEM_PROMPT,
                input=prompt_text,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": OPPONENT_DOSSIER_JSON_SCHEMA,
                },
                generation_config={"max_output_tokens": 32768},
            )
            _log_interaction_usage(
                "scouting_report",
                interaction,
                on_usage=self._on_usage,
                model=self.settings.gemini_model,
                fencer=fencer_label or None,
                opponent=opponent.get("name"),
            )
            output_text = getattr(interaction, "output_text", None)
            if not output_text:
                raise RuntimeError("Gemini returned an empty response for scouting report synthesis.")
            return OpponentDossierOutput.model_validate_json(output_text)

        return _call_with_transient_retry(
            _run_and_parse_dossier,
            label="scouting report update",
            on_status=on_status,
        )

    def resynthesize_bout_summary(
        self,
        *,
        bout: dict[str, Any],
        on_status: Optional[Callable[[str], None]] = None,
    ) -> dict[str, Any]:
        """Re-synthesize a Bout Report's summary & takeaways from its edited touch-by-touch log."""
        client = self._get_client()
        summary_schema = {
            "type": "OBJECT",
            "properties": {
                "bout_summary": {"type": "STRING"},
                "for_next_time": {"type": "ARRAY", "items": {"type": "STRING"}},
                "what_worked": {"type": "ARRAY", "items": {"type": "STRING"}},
                "tactical_mistakes": {"type": "ARRAY", "items": {"type": "STRING"}},
                "execution_errors": {"type": "ARRAY", "items": {"type": "STRING"}},
                "opponent_adjustments": {"type": "ARRAY", "items": {"type": "STRING"}},
            },
            "required": [
                "bout_summary",
                "for_next_time",
                "what_worked",
                "tactical_mistakes",
                "execution_errors",
                "opponent_adjustments",
            ],
        }
        payload = {
            "fencer_name": bout["fencer_name"],
            "opponent_name": bout["opponent_name"],
            "opponent_handedness": bout["opponent_handedness"],
            "tournament_event": bout["tournament_event"],
            "bout_date": bout["bout_date"],
            "final_score": bout.get("final_score") or "",
            "touches_for": bout.get("touches_for", 0),
            "touches_against": bout.get("touches_against", 0),
            "previous_summary": bout.get("bout_summary", ""),
            "touches": [
                {
                    "period": t["period"],
                    "timestamp": t["timestamp"],
                    "score_before": t.get("score_before"),
                    "strip_zone": t["strip_zone"],
                    "phase": t["phase"],
                    "result": t["result"],
                    "error_type": t["error_type"],
                    "habit_tag": t["habit_tag"],
                    "action_type": t.get("action_type"),
                    "target_line": t.get("target_line"),
                    "opp_tendency": t.get("opp_tendency"),
                    "action_summary": t["action_summary"],
                    "needs_verification": t["needs_verification"],
                }
                for t in bout.get("touches", [])
            ],
        }
        system_prompt = (
            f"You are an expert foil fencing tactical analyst. The user has reviewed and corrected "
            f"the metadata or touch-by-touch log for {bout['fencer_name']} vs. {bout['opponent_name']}. "
            f"Re-synthesize an accurate, concise Bout Report (bout_summary, 3-5 for_next_time cues in "
            f"'Actionable Cue: specific detail' format, what_worked, tactical_mistakes, execution_errors, "
            f"and opponent_adjustments) grounded strictly in the corrected touch log below. "
            f"Always refer to our fencer as {bout['fencer_name']} and the opponent as {bout['opponent_name']} "
            f"(if previous_summary or touch notes mention a different name, replace it with the current metadata). "
            f"{FOIL_TERMINOLOGY_RULE}"
        )
        interaction = _call_with_transient_retry(
            lambda: client.interactions.create(
                model=self.settings.gemini_model,
                system_instruction=system_prompt,
                input=json.dumps(payload, indent=2),
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": summary_schema,
                },
                generation_config={"max_output_tokens": 16384},
            ),
            label="bout report update",
            on_status=on_status,
        )
        _log_interaction_usage(
            "bout_report_refresh",
            interaction,
            on_usage=self._on_usage,
            model=self.settings.gemini_model,
            bout=f"{bout['fencer_name']} vs. {bout['opponent_name']}",
        )
        output_text = getattr(interaction, "output_text", None)
        if not output_text:
            raise RuntimeError("Gemini returned an empty response for bout report update.")
        return json.loads(output_text)

    def synthesize_fencer_notes(
        self,
        *,
        fencer: dict[str, Any],
        source_label: str,
        text_notes: str = "",
        attachments: Optional[list[dict[str, Any]]] = None,
        recent_notes: Optional[list[dict[str, Any]]] = None,
    ) -> FencerProfileNotesSynthesisOutput:
        """Read uploaded photos/docs or Google Doc text and synthesize an updated development profile + focus areas."""
        client = self._get_client()
        fencer_name = fencer.get("name", "Fencer")
        weapon = fencer.get("weapon") or "Women's Foil"
        age_categories = fencer.get("age_categories") or weapon
        existing_focus = (fencer.get("focus_areas") or "").strip()
        existing_profile = (fencer.get("development_profile") or "").strip()

        system_prompt = (
            f"You are an expert USA Fencing foil coach helping track long-term development for {fencer_name} "
            f"({age_categories}, {weapon}). You will receive newly uploaded handwritten notebook photos, phone "
            f"note screenshots, documents, and/or Google Doc text taken after lessons and tournaments, along with "
            f"{fencer_name}'s existing development profile and current focus areas.\n"
            "Your job:\n"
            "1. Carefully transcribe and distill the new notes (including reading handwritten pages accurately, "
            "preserving specific coach cues, bladework/footwork drills, distance/timing details, tactical realizations, "
            "and tournament lessons) into clear `- **Topic:** detail` bullet points in extracted_notes. Do NOT lose "
            "meaningful technical or tactical detail by over-summarizing.\n"
            "2. Maintain a MASTER CUMULATIVE AGGREGATION across ALL sources (handwritten notebook photos, phone "
            "screenshots, uploaded docs, and Google Doc updates) in updated_development_profile using `- **Label:** detail` "
            "bullets (and optional `### Section` headers like Strengths, Technical & Tactical Growth Areas, Practice "
            "Priorities). NEVER discard or overwrite earlier takeaways from other sources when a new source arrives—"
            "merge and integrate the new points cleanly into the existing master profile, consolidating true duplicates "
            "only. WEIGHT MORE RECENT NOTES MORE HEAVILY (especially the newly ingested notes and newer dated entries—"
            "surface the latest coach corrections and priorities prominently). Do NOT artificially compress or truncate "
            "useful coaching details, drills, or specific cues—keep it well-organized and scannable, even if thorough.\n"
            "3. Produce updated_focus_areas as clear `- **Cue:** detail` bullet points capturing the highest-priority "
            "active technical/tactical habits and coach cues for Gemini to watch during bout video analysis, synthesized "
            "across all sources and heavily weighted toward the most recent lessons and tournaments.\n"
            "4. Write a 1-sentence change_summary explaining what was incorporated.\n"
            f"{FOIL_TERMINOLOGY_RULE}"
        )

        input_parts: list[dict[str, Any]] = []
        for idx, att in enumerate(attachments or [], start=1):
            filename = str(att.get("filename") or f"attachment-{idx}")
            mime_type = str(att.get("mime_type") or "application/octet-stream").lower()
            raw_bytes: bytes = att["bytes"]
            b64_data = base64.b64encode(raw_bytes).decode("ascii")
            input_parts.append({"type": "text", "text": f"Attachment {idx} ({filename}):"})
            if mime_type.startswith("image/"):
                input_parts.append(
                    {
                        "type": "image",
                        "mime_type": mime_type,
                        "data": b64_data,
                    }
                )
            elif mime_type == "application/pdf":
                input_parts.append(
                    {
                        "type": "document",
                        "mime_type": "application/pdf",
                        "data": b64_data,
                    }
                )

        recent_snippet = ""
        if recent_notes:
            lines = [
                f"- [{n.get('created_at', '')[:10]} | {n.get('source_label', '')}] {n.get('extracted_notes', '')}"
                for n in recent_notes[:15]
                if (n.get("extracted_notes") or "").strip()
            ]
            if lines:
                recent_snippet = "\n\nRecent Previously Ingested Notes:\n" + "\n".join(lines)

        text_block = (
            f"Fencer: {fencer_name} ({age_categories}, {weapon})\n"
            f"Source: {source_label}\n\n"
            f"Existing Current Focus Areas:\n{existing_focus or '(none yet)'}\n\n"
            f"Existing Development Profile:\n{existing_profile or '(none yet)'}"
            f"{recent_snippet}\n\n"
            f"New Text / Document Notes:\n{(text_notes or '').strip() or '(see attached images/PDFs above)'}\n\n"
            "Synthesize extracted_notes, updated_development_profile, updated_focus_areas, and change_summary."
        )
        input_parts.append({"type": "text", "text": text_block})

        def _run_and_parse_notes() -> FencerProfileNotesSynthesisOutput:
            interaction = client.interactions.create(
                model=self.settings.gemini_model,
                system_instruction=system_prompt,
                input=input_parts,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": FENCER_NOTES_SYNTHESIS_JSON_SCHEMA,
                },
                generation_config={"max_output_tokens": 8192},
            )
            _log_interaction_usage(
                "fencer_notes_synthesis",
                interaction,
                on_usage=self._on_usage,
                model=self.settings.gemini_model,
                fencer=fencer_name,
            )
            output_text = getattr(interaction, "output_text", None)
            if not output_text:
                raise RuntimeError("Gemini returned an empty response while reading fencer notes.")
            return FencerProfileNotesSynthesisOutput.model_validate_json(output_text)

        return _call_with_transient_retry(
            _run_and_parse_notes,
            label=f"fencer notes synthesis ({fencer_name})",
        )
