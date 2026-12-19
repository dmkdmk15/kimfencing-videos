from __future__ import annotations

import json
import logging
import time
from pathlib import Path
from typing import Any, Callable, Optional, TypeVar

from backend.config import Settings
from backend.schemas import (
    BOUT_ANALYSIS_JSON_SCHEMA,
    OPPONENT_DOSSIER_JSON_SCHEMA,
    BoutAnalysisOutput,
    OpponentDossierOutput,
)

logger = logging.getLogger(__name__)
T = TypeVar("T")

TRANSIENT_RETRY_DELAYS = (10.0, 25.0, 45.0)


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


DOSSIER_SYSTEM_PROMPT = (
    "You are an expert foil fencing coach maintaining a living opponent scouting dossier. "
    "Given the opponent's previous scouting dossier (if any), their chronological bout history, "
    "and the newly analyzed bout JSON, synthesize an updated, concise, phone-readable 1-page scouting report "
    "that tracks how the opponent has evolved, what has consistently worked against them, recurring traps to avoid, "
    "and 3-5 concrete rematch cues. "
    "CRITICAL RECENCY & TREND RULES: When synthesizing across multiple bouts, always weight more recent bouts "
    "more heavily than older bouts—your opponent_style_profile, traps_to_avoid, and rematch_game_plan must reflect "
    "how this opponent fences RIGHT NOW, not outdated habits from earlier bouts. In evolution_and_adjustments, "
    "explicitly flag any emerging trends, tactical shifts, or changes in approach/behavior between earlier and more "
    "recent bouts (e.g., new actions they added, adjustments after prior losses, shifts in tempo/distance/preparation, "
    "or old habits that have faded vs. intensified), citing bout dates or tournaments."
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
    ) -> None:
        self.settings = settings
        self._client = client
        self.file_poll_interval = file_poll_interval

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
        side = metadata.get("fencer_side", "Left")
        visual_id = (metadata.get("visual_identifier") or "").strip() or (
            "name typically printed on the back of their lamé; camera is often positioned behind our fencer"
        )
        opponent_name = metadata["opponent_name"]
        opp_hand = metadata.get("opponent_handedness", "Right")
        scores = (metadata.get("final_score") or "").strip() or "Not provided"
        progression = (metadata.get("score_progression") or "").strip()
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
        return (
            f"You are an expert foil fencing tactical analyst. Analyze both the visual action AND the audio track "
            f"of the uploaded bout video(s) for {fencer_name} (user-indicated starting side: {side}, {visual_id}) against "
            f"{opponent_name} ({opp_hand}-handed). Final/period scores provided: {scores}. "
            f"{progression_instruction}"
            f"TOUCH DETECTION (START-LINE RESET SIGNAL): In foil fencing, off-target (white light) and simultaneous/no-touch "
            f"halts restart right where the fencers stopped on the strip—whereas fencers walking back and lining up at the "
            f"two en-garde start lines after a halt is a STRONG visual signal that a valid scoring point was just awarded "
            f"(aside from the opening en-garde of a period). Use these start-line resets to anchor every scoring touch, and "
            f"pair them chronologically with the provided score progression to determine exactly who earned each point. "
            f"FENCER IDENTIFICATION (SOFT SIDE HINT): Treat the user-entered starting side ({side}) as a SOFT signal, "
            f"not a hard rule—users occasionally mis-enter Left vs. Right. Always cross-check stronger visual and contextual "
            f"signals first: (1) the last name printed on the back of the lamé, (2) camera perspective (family videos are "
            f"typically filmed from behind {fencer_name}), (3) handedness (e.g., if one fencer is right-handed and the other "
            f"is left-handed), and (4) the scoring box / provided final and period scores. If the visual evidence clearly "
            f"contradicts the user-entered side, trust the visual evidence to track {fencer_name} accurately and briefly note "
            f"the side correction in bout_summary. "
            f"Log every scoring touch (and major tactical turning points). "
            f"Use ONLY the allowed enum values for strip_zone, phase, error_type, and habit_tag. "
            f"Separate tactical mistakes (wrong plan/zone/tempo) from execution errors (right read, missed finish/distance/parry)—"
            f"classify every error touch strictly as either tactical OR execution based on the primary root cause (never both). "
            f"Factor in audible strip-side coaching (e.g., coach affirmations that an action was the right idea, tactical cues between touches) "
            f"and referee verbal calls/buzzers to confirm right-of-way and identify cases where {fencer_name} made the right tactical read "
            f"or where the referee may have missed a call (note disputed/borderline ref calls in action_summary rather than blaming tactics). "
            f"PRIORITY OVERTIME (PRIO): If a DE bout goes to a 1-minute sudden-death Priority round after Period 3, log any touch(es) "
            f"from that overtime period with period: 4, and explicitly evaluate what worked or broke down under sudden-death priority pressure "
            f"(tempo control, distance management, nerves, protecting vs. forcing initiative) in bout_summary, what_worked, tactical_mistakes, "
            f"execution_errors, and for_next_time. "
            f"Flag any touch where the scoring box light, fast blade contact, or referee call was obscured or disputed (and not already resolved by a provided score progression) by setting needs_verification: true."
        )

    def analyze_bout_videos(
        self,
        *,
        clip_paths: list[Path],
        metadata: dict[str, Any],
        fencer_profile: Optional[dict[str, Any]] = None,
        on_status: Optional[Callable[[str], None]] = None,
    ) -> BoutAnalysisOutput:
        if not clip_paths:
            raise ValueError("No compressed video clips provided for Gemini analysis.")

        client = self._get_client()
        uploaded_files: list[Any] = []
        try:
            total = len(clip_paths)
            for idx, clip_path in enumerate(clip_paths, start=1):
                if on_status:
                    on_status(f"Uploading clip {idx} of {total} to Gemini...")
                uploaded = client.files.upload(file=str(clip_path))
                uploaded_files.append(uploaded)

                if on_status and _file_state_name(uploaded) != "ACTIVE":
                    on_status(f"Waiting for Gemini to process clip {idx} of {total}...")

                deadline = time.monotonic() + 600.0
                while _file_state_name(uploaded) != "ACTIVE":
                    state_name = _file_state_name(uploaded)
                    if state_name == "FAILED":
                        raise RuntimeError(f"Gemini Files API processing failed for {clip_path.name}.")
                    if time.monotonic() > deadline:
                        raise TimeoutError(f"Timed out waiting for Gemini Files API ACTIVE state on {clip_path.name}.")
                    time.sleep(self.file_poll_interval)
                    uploaded = client.files.get(name=uploaded.name)
                    uploaded_files[-1] = uploaded

            input_parts: list[dict[str, Any]] = []
            for idx, (clip_path, remote_file) in enumerate(zip(clip_paths, uploaded_files), start=1):
                input_parts.append(
                    {
                        "type": "text",
                        "text": f"Clip {idx} of {total} ({clip_path.name}) in chronological order:",
                    }
                )
                input_parts.append(
                    {
                        "type": "video",
                        "uri": remote_file.uri,
                        "mime_type": getattr(remote_file, "mime_type", None) or "video/mp4",
                        "processing": {
                            "type": "static",
                            "fps": self.settings.gemini_video_fps,
                        },
                    }
                )

            focus_context = ""
            if fencer_profile and fencer_profile.get("focus_areas"):
                focus_context = (
                    f"\nPrimary fencer context ({fencer_profile['name']}, "
                    f"{fencer_profile.get('age_categories', 'Women\'s Foil')}): "
                    f"{fencer_profile['focus_areas']}"
                )

            input_parts.append(
                {
                    "type": "text",
                    "text": (
                        f"Weapon & Ruleset: Youth Women's Foil under USA Fencing right-of-way rules.\n"
                        f"Tournament / Round: {metadata.get('tournament_event', 'Tournament Bout')}\n"
                        f"Bout Date: {metadata.get('bout_date', '')}\n"
                        f"Fencer Side at Start: {metadata.get('fencer_side', 'Left')} | "
                        f"Visual Identifier: {metadata.get('visual_identifier') or 'N/A'}\n"
                        f"Opponent: {metadata.get('opponent_name')} ({metadata.get('opponent_handedness', 'Right')}-handed)\n"
                        f"Provided Score / Periods: {metadata.get('final_score') or 'N/A'}\n"
                        f"Provided Touch-by-Touch Score Progression ({metadata.get('fencer_name')}'s score first): "
                        f"{(metadata.get('score_progression') or '').strip() or 'Not provided'}"
                        f"{focus_context}\n\n"
                        "Instructions: Analyze both the video and audio track of all uploaded period clips sequentially "
                        "(including referee calls, scoring-box buzzers, and audible strip-side coach affirmations or cues). "
                        "Log every scoring touch with MM:SS timestamp within the corresponding clip/period, strip_zone, phase, "
                        "result, error_type, habit_tag, opp_tendency, action_summary, and needs_verification. "
                        "If coach audio or visual evidence indicates our fencer had the right tactical read or the referee "
                        "may have missed a call, note that in action_summary and avoid misclassifying it as a tactical mistake. "
                        "Also include 1-5 key_turning_points (major tactical shifts or momentum swings with timestamps) "
                        "and 3-5 for_next_time rematch adjustments written directly to our fencer in "
                        "'Actionable Cue Title: specific tactical and execution detail referencing timestamps' format."
                    ),
                }
            )

            if on_status:
                on_status(f"Analyzing {total} clip(s)...")

            interaction = _call_with_transient_retry(
                lambda: client.interactions.create(
                    model=self.settings.gemini_model,
                    system_instruction=self.build_bout_system_prompt(metadata=metadata),
                    input=input_parts,
                    response_format={
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": BOUT_ANALYSIS_JSON_SCHEMA,
                    },
                    generation_config={"max_output_tokens": 65536},
                ),
                label="video analysis",
                on_status=on_status,
            )
            output_text = getattr(interaction, "output_text", None)
            if not output_text:
                raise RuntimeError("Gemini returned an empty response for bout video analysis.")
            return BoutAnalysisOutput.model_validate_json(output_text)
        finally:
            for remote_file in uploaded_files:
                file_name = getattr(remote_file, "name", None)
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

        prompt_payload = {
            "opponent_profile": {
                "name": opponent["name"],
                "handedness": opponent["handedness"],
                "h2h_record": opponent.get("record_label", "0-0"),
                "bouts_logged": opponent.get("bouts_count", len(all_bouts_summary)),
                "recurring_tendency_tags": top_tendencies,
            },
            "previous_scouting_dossier": previous_dossier_payload,
            "bouts_history_chronological": [
                {
                    "recency_rank": len(all_bouts_summary) - idx,  # 1 = most recent bout
                    "bout_date": b["bout_date"],
                    "fencer_name": b["fencer_name"],
                    "tournament_event": b["tournament_event"],
                    "final_score": b["final_score"],
                    "touches_for": b["touches_for"],
                    "touches_against": b["touches_against"],
                    "outcome": b.get("outcome"),
                    "bout_summary": b.get("bout_summary", ""),
                }
                for idx, b in enumerate(reversed(all_bouts_summary))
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
                        "opp_tendency": t["opp_tendency"],
                        "action_summary": t["action_summary"],
                        "needs_verification": t["needs_verification"],
                    }
                    for t in latest_bout.get("touches", [])
                ],
            },
        }

        prompt_text = (
            "Synthesize an updated 1-page living opponent scouting report from the JSON below. "
            "Weight more recent bouts (lower recency_rank, especially latest_bout_full_analysis) more heavily "
            "when describing current style and rematch cues, and explicitly call out any behavioral trends, "
            "adaptations, or changes in approach across bouts over time.\n\n"
            + json.dumps(prompt_payload, indent=2)
        )

        interaction = _call_with_transient_retry(
            lambda: client.interactions.create(
                model=self.settings.gemini_model,
                system_instruction=DOSSIER_SYSTEM_PROMPT,
                input=prompt_text,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": OPPONENT_DOSSIER_JSON_SCHEMA,
                },
                generation_config={"max_output_tokens": 32768},
            ),
            label="scouting report update",
            on_status=on_status,
        )
        output_text = getattr(interaction, "output_text", None)
        if not output_text:
            raise RuntimeError("Gemini returned an empty response for scouting report synthesis.")
        return OpponentDossierOutput.model_validate_json(output_text)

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
                    "opp_tendency": t.get("opp_tendency"),
                    "action_summary": t["action_summary"],
                    "needs_verification": t["needs_verification"],
                }
                for t in bout.get("touches", [])
            ],
        }
        system_prompt = (
            f"You are an expert foil fencing tactical analyst. The user has reviewed and corrected "
            f"the touch-by-touch log for {bout['fencer_name']} vs. {bout['opponent_name']}. "
            f"Re-synthesize an accurate, concise Bout Report (bout_summary, 3-5 for_next_time cues in "
            f"'Actionable Cue: specific detail' format, what_worked, tactical_mistakes, execution_errors, "
            f"and opponent_adjustments) grounded strictly in the corrected touch log below."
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
        output_text = getattr(interaction, "output_text", None)
        if not output_text:
            raise RuntimeError("Gemini returned an empty response for bout report update.")
        return json.loads(output_text)
