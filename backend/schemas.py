from __future__ import annotations

from enum import Enum
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field, field_validator


class StripZone(str, Enum):
    OWN_WARNING_BOX = "own_warning_box"
    OWN_HALF = "own_half"
    MIDDLE = "middle"
    OPPONENT_HALF = "opponent_half"
    OPPONENT_WARNING_BOX = "opponent_warning_box"


LEGACY_STRIP_ZONE_MAP: dict[str, str] = {
    "defending_half": StripZone.OWN_HALF.value,
    "attacking_half": StripZone.OPPONENT_HALF.value,
}


def normalize_strip_zone(value: Any) -> Any:
    if isinstance(value, str):
        return LEGACY_STRIP_ZONE_MAP.get(value.strip(), value)
    return value


class BoutPhase(str, Enum):
    OFF_THE_LINE = "off_the_line"
    OWN_MARCH = "own_march"
    DEFENSE_VS_MARCH = "defense_vs_march"
    PULL_SHORT_TAKEOVER = "pull_short_takeover"
    COUNTERATTACK_AIP = "counterattack_aip"
    CLOSE_QUARTERS = "close_quarters"


class ActionType(str, Enum):
    DIRECT_ATTACK = "direct_attack"
    COMPOUND_FEINT = "compound_feint"
    BEAT_ATTACK = "beat_attack"
    PARRY_4_RIPOSTE = "parry_4_riposte"
    PARRY_6_RIPOSTE = "parry_6_riposte"
    CIRCLE_6_RIPOSTE = "circle_6_riposte"
    OTHER_PARRY_RIPOSTE = "other_parry_riposte"
    ATTACK_IN_PREP = "attack_in_prep"
    COUNTERATTACK = "counterattack"
    REMISE = "remise"
    OTHER = "other"


class TargetLine(str, Enum):
    INSIDE_CHEST = "inside_chest"
    OUTSIDE_CHEST = "outside_chest"
    LOW_LINE = "low_line"
    SHOULDER_FLICK = "shoulder_flick"
    UNKNOWN = "unknown"


class TouchResult(str, Enum):
    TOUCH_FOR = "touch_for"
    TOUCH_AGAINST = "touch_against"
    NO_TOUCH = "no_touch"


class ErrorType(str, Enum):
    NONE = "none"
    TACTICAL = "tactical"
    EXECUTION = "execution"


class HabitTag(str, Enum):
    NONE = "none"
    HIGH_PANIC_PARRY = "high_panic_parry"
    COLLAPSED_DISTANCE = "collapsed_distance"
    PASSIVE_RETREAT = "passive_retreat"
    STATIC_FEET = "static_feet"
    PREDICTABLE_TEMPO = "predictable_tempo"
    COUNTER_INTO_LUNGE = "counter_into_lunge"
    LATE_TAKEOVER = "late_takeover"
    TELEGRAPHED_FINISH = "telegraphed_finish"
    MISSED_SEARCH = "missed_search"
    RUSHED_RIPOSTE = "rushed_riposte"
    LATE_FINISH = "late_finish"
    POSITIVE_COMPACT_PARRY_RIPOSTE = "positive_compact_parry_riposte"
    POSITIVE_CONTROLLED_MARCH = "positive_controlled_march"
    POSITIVE_DISTANCE_PULL = "positive_distance_pull"
    POSITIVE_FAST_INITIATIVE = "positive_fast_initiative"
    POSITIVE_AIP_DISRUPTION = "positive_aip_disruption"


NEGATIVE_HABIT_TAGS: tuple[str, ...] = (
    HabitTag.HIGH_PANIC_PARRY.value,
    HabitTag.COLLAPSED_DISTANCE.value,
    HabitTag.PASSIVE_RETREAT.value,
    HabitTag.STATIC_FEET.value,
    HabitTag.PREDICTABLE_TEMPO.value,
    HabitTag.COUNTER_INTO_LUNGE.value,
    HabitTag.LATE_TAKEOVER.value,
    HabitTag.TELEGRAPHED_FINISH.value,
    HabitTag.MISSED_SEARCH.value,
    HabitTag.RUSHED_RIPOSTE.value,
    HabitTag.LATE_FINISH.value,
)

POSITIVE_HABIT_TAGS: tuple[str, ...] = (
    HabitTag.POSITIVE_COMPACT_PARRY_RIPOSTE.value,
    HabitTag.POSITIVE_CONTROLLED_MARCH.value,
    HabitTag.POSITIVE_DISTANCE_PULL.value,
    HabitTag.POSITIVE_FAST_INITIATIVE.value,
    HabitTag.POSITIVE_AIP_DISRUPTION.value,
)


class TouchAnalysisItem(BaseModel):
    period: int = Field(ge=1)
    clip_index: Optional[int] = Field(
        default=None,
        ge=1,
        description="1-based index of the uploaded video clip containing this touch.",
    )
    timestamp: str = Field(description="MM:SS format")
    score_before: Optional[str] = Field(default=None, description="e.g. 4-2")
    strip_zone: StripZone
    phase: BoutPhase
    result: TouchResult
    error_type: ErrorType
    habit_tag: HabitTag
    action_type: Optional[ActionType] = None
    target_line: Optional[TargetLine] = None
    opp_tendency: Optional[str] = Field(
        default=None,
        description="Short tag of opponent behavior (e.g., withdrawn_arm_march, middle_step_in, duck_counter).",
    )
    action_summary: str
    needs_verification: bool

    @field_validator("strip_zone", mode="before")
    @classmethod
    def _normalize_zone(cls, v: Any) -> Any:
        return normalize_strip_zone(v)


class BoutAnalysisOutput(BaseModel):
    bout_summary: str = Field(
        description="3-4 sentence high-level tactical diagnosis of how the bout was won or lost."
    )
    key_turning_points: list[str] = Field(
        default_factory=list,
        description="1-5 key turning points during the bout where something significant shifted the flow (tactical adjustment, momentum swing start/end, period reset), with timestamps.",
    )
    for_next_time: list[str] = Field(
        default_factory=list,
        description="3-5 concrete rematch adjustments written directly to our fencer in 'Actionable Cue: specific execution detail with timestamps' format.",
    )
    what_worked: list[str] = Field(
        description="Top 2-4 repeatable scoring engines that worked for our fencer, with timestamps."
    )
    tactical_mistakes: list[str] = Field(
        description="Game-plan or strategic errors with timestamps."
    )
    execution_errors: list[str] = Field(
        description="Right tactical decision but rough technical execution, with timestamps."
    )
    opponent_adjustments: list[str] = Field(
        description="Key tactics or mid-bout adaptations the opponent used."
    )
    touches: list[TouchAnalysisItem]


class RematchCueItem(BaseModel):
    cue_title: str
    strip_zone: str
    execution_detail: str


class OpponentDossierOutput(BaseModel):
    opponent_style_profile: str = Field(
        description="Concise 2-3 sentence summary of opponent's build, handedness, and core game."
    )
    evolution_and_adjustments: str = Field(
        description="How this opponent has adapted across bouts over time."
    )
    what_has_worked: list[str] = Field(
        description="Proven scoring plays against this opponent across all bouts."
    )
    traps_to_avoid: list[str] = Field(
        description="Recurring traps or habits that consistently give this opponent free touches."
    )
    rematch_game_plan: list[RematchCueItem]


BOUT_ANALYSIS_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "bout_summary": {
            "type": "string",
            "description": "3-4 sentence high-level tactical diagnosis of how the bout was won or lost.",
        },
        "key_turning_points": {
            "type": "array",
            "items": {"type": "string"},
            "description": "1-5 key turning points during the bout when something significant changed the flow (tactical adjustment, start/end of momentum swings), with period and timestamps.",
        },
        "for_next_time": {
            "type": "array",
            "items": {"type": "string"},
            "description": "3-5 concrete rematch adjustments written directly to our fencer in 'Bold Cue Title: concrete tactical and execution detail referencing timestamps from this bout' format.",
        },
        "what_worked": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Top 2-4 repeatable scoring engines that worked for our fencer, with timestamps.",
        },
        "tactical_mistakes": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Game-plan or strategic errors with timestamps.",
        },
        "execution_errors": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Right tactical decision but rough technical execution, with timestamps.",
        },
        "opponent_adjustments": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Key tactics or mid-bout adaptations the opponent used.",
        },
        "touches": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "period": {"type": "integer"},
                    "clip_index": {
                        "type": "integer",
                        "description": "1-based index of the uploaded video clip containing this touch (e.g., 1 for Clip 1, 2 for Clip 2, etc.).",
                    },
                    "timestamp": {"type": "string", "description": "MM:SS format"},
                    "score_before": {"type": "string", "description": "e.g. 4-2"},
                    "strip_zone": {
                        "type": "string",
                        "enum": [z.value for z in StripZone],
                        "description": "Physical location on the 14m strip relative to our fencer's starting side, anchored at the midpoint between the two fencers at the moment of the touch (or the 2m warning box if the retreating fencer is inside it)—never infer from who scored or attacked: own_warning_box, own_half (our en-garde to warning line), middle (between en-garde lines), opponent_half (opponent's en-garde to warning line), opponent_warning_box.",
                    },
                    "phase": {
                        "type": "string",
                        "enum": [p.value for p in BoutPhase],
                    },
                    "result": {
                        "type": "string",
                        "enum": [TouchResult.TOUCH_FOR.value, TouchResult.TOUCH_AGAINST.value],
                    },
                    "error_type": {
                        "type": "string",
                        "enum": [e.value for e in ErrorType],
                    },
                    "habit_tag": {
                        "type": "string",
                        "enum": [h.value for h in HabitTag],
                    },
                    "action_type": {
                        "type": "string",
                        "enum": [a.value for a in ActionType],
                        "description": "Scoring fencer's primary blade action or finish.",
                    },
                    "target_line": {
                        "type": "string",
                        "enum": [t.value for t in TargetLine],
                        "description": "Valid lamé target area where the scoring touch landed (or unknown if obscured).",
                    },
                    "opp_tendency": {
                        "type": "string",
                        "description": "Short tag of opponent behavior (e.g., withdrawn_arm_march, middle_step_in, duck_counter).",
                    },
                    "action_summary": {"type": "string"},
                    "needs_verification": {"type": "boolean"},
                },
                "required": [
                    "period",
                    "timestamp",
                    "strip_zone",
                    "phase",
                    "result",
                    "error_type",
                    "habit_tag",
                    "action_summary",
                    "needs_verification",
                ],
            },
        },
    },
    "required": [
        "bout_summary",
        "key_turning_points",
        "for_next_time",
        "what_worked",
        "tactical_mistakes",
        "execution_errors",
        "opponent_adjustments",
        "touches",
    ],
}


OPPONENT_DOSSIER_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "opponent_style_profile": {
            "type": "string",
            "description": "Concise 2-3 sentence summary of opponent's build, handedness, and core game.",
        },
        "evolution_and_adjustments": {
            "type": "string",
            "description": "How this opponent has adapted across bouts over time.",
        },
        "what_has_worked": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Proven scoring plays against this opponent across all bouts.",
        },
        "traps_to_avoid": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Recurring traps or habits that consistently give this opponent free touches.",
        },
        "rematch_game_plan": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "cue_title": {"type": "string"},
                    "strip_zone": {"type": "string"},
                    "execution_detail": {"type": "string"},
                },
                "required": ["cue_title", "strip_zone", "execution_detail"],
            },
        },
    },
    "required": [
        "opponent_style_profile",
        "evolution_and_adjustments",
        "what_has_worked",
        "traps_to_avoid",
        "rematch_game_plan",
    ],
}


class BoutMetadataInput(BaseModel):
    fencer_name: str = Field(min_length=1, max_length=120)
    opponent_name: str = Field(min_length=1, max_length=120)
    opponent_handedness: Literal["Right", "Left"] = "Right"
    fencer_side: Literal["Auto", "Left", "Right"] = "Auto"
    visual_identifier: Optional[str] = Field(default=None, max_length=240)
    tournament_event: str = Field(min_length=1, max_length=160)
    final_score: Optional[str] = Field(default=None, max_length=120)
    score_progression: Optional[str] = Field(default=None, max_length=400)
    bout_notes: Optional[str] = Field(default=None, max_length=600)
    bout_date: Optional[str] = Field(default=None, max_length=20)
    replace_bout_id: Optional[str] = Field(default=None, max_length=80)


class FencerProfileNotesSynthesisOutput(BaseModel):
    extracted_notes: str = Field(
        description="Detailed structured transcription/summary of the newly ingested lesson or tournament notes, preserving specific coach cues, drills, and tactical/technical details."
    )
    updated_development_profile: str = Field(
        description="Thorough, well-structured bulleted living development profile synthesizing long-term strengths, technical/tactical growth areas, and concrete practice priorities—weighting more recent notes more heavily without losing important coaching detail."
    )
    updated_focus_areas: str = Field(
        description="Clear, detailed bulleted list of the highest-priority active technical/tactical habits and coach cues for Gemini to watch during bout video analysis, weighted toward the most recent notes."
    )
    change_summary: str = Field(
        description="One concise sentence explaining what new takeaways were incorporated into the profile."
    )


FENCER_NOTES_SYNTHESIS_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "extracted_notes": {
            "type": "string",
            "description": "Detailed structured transcription/summary of the newly ingested lesson or tournament notes (`- **Topic:** detail` bullets preserving specific coach feedback, drills, bladework/footwork cues, and tournament takeaways).",
        },
        "updated_development_profile": {
            "type": "string",
            "description": "Well-structured, detailed living development profile using `- **Label:** detail` bullets (and optional `### Section` headers) combining existing long-term profile with the new notes. Weight more recent notes more heavily, and preserve concrete technical/tactical specifics and drills rather than over-compressing.",
        },
        "updated_focus_areas": {
            "type": "string",
            "description": "Clear, detailed `- **Cue:** detail` bullet points of active high-priority technical/tactical cues for Gemini bout video analysis, prioritizing the most recent lesson and tournament notes without dropping concrete details.",
        },
        "change_summary": {
            "type": "string",
            "description": "One concise sentence describing what was added or updated from these notes.",
        },
    },
    "required": [
        "extracted_notes",
        "updated_development_profile",
        "updated_focus_areas",
        "change_summary",
    ],
}


class FencerCreateInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    handedness: Literal["Right", "Left"] = "Right"
    weapon: Literal["Women's Foil", "Men's Foil"] = "Women's Foil"
    club: str = Field(default="", max_length=120)
    age_categories: str = Field(default="", max_length=120)
    focus_areas: str = Field(default="", max_length=4000)
    development_profile: str = Field(default="", max_length=8000)
    notes_doc_url: str = Field(default="", max_length=500)


class FencerPatchInput(BaseModel):
    handedness: Optional[Literal["Right", "Left"]] = None
    weapon: Optional[Literal["Women's Foil", "Men's Foil"]] = None
    club: Optional[str] = Field(default=None, max_length=120)
    age_categories: Optional[str] = Field(default=None, max_length=120)
    focus_areas: Optional[str] = Field(default=None, max_length=4000)
    development_profile: Optional[str] = Field(default=None, max_length=8000)
    notes_doc_url: Optional[str] = Field(default=None, max_length=500)


class AnalysisSettingsPatchInput(BaseModel):
    gemini_video_fps: Optional[float] = Field(default=None, ge=0.5, le=4.0)
    gemini_model: Optional[Literal["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"]] = None


class OpponentCreateInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    handedness: Literal["Right", "Left"] = "Right"


class TouchPatchInput(BaseModel):
    period: Optional[int] = Field(default=None, ge=1, le=4)
    timestamp: Optional[str] = Field(default=None, min_length=1, max_length=20)
    score_before: Optional[str] = Field(default=None, max_length=20)
    opp_tendency: Optional[str] = Field(default=None, max_length=120)
    result: Optional[TouchResult] = None
    habit_tag: Optional[HabitTag] = None
    error_type: Optional[ErrorType] = None
    action_summary: Optional[str] = Field(default=None, min_length=1, max_length=1000)
    needs_verification: Optional[bool] = None
    strip_zone: Optional[StripZone] = None
    phase: Optional[BoutPhase] = None
    action_type: Optional[ActionType] = None
    target_line: Optional[TargetLine] = None

    @field_validator("strip_zone", mode="before")
    @classmethod
    def _normalize_zone(cls, v: Any) -> Any:
        return normalize_strip_zone(v)


class BoutMetadataPatchInput(BaseModel):
    fencer_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    opponent_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    opponent_handedness: Optional[Literal["Right", "Left"]] = None
    fencer_side: Optional[Literal["Auto", "Left", "Right"]] = None
    tournament_event: Optional[str] = Field(default=None, min_length=1, max_length=160)
    final_score: Optional[str] = Field(default=None, max_length=120)
    bout_date: Optional[str] = Field(default=None, max_length=20)
