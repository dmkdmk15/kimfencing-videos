from __future__ import annotations

import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Optional, Protocol

from backend.schemas import (
    NEGATIVE_HABIT_TAGS,
    POSITIVE_HABIT_TAGS,
    BoutAnalysisOutput,
    BoutPhase,
    OpponentDossierOutput,
    StripZone,
    normalize_strip_zone,
)

DEFAULT_FENCER_SEEDS = [
    {
        "name": "Rylie Kim",
        "handedness": "Right",
        "club": "Maximum Fencing Club",
        "age_categories": "Y12 / Y14 Women's Foil",
        "focus_areas": (
            "Maintaining compact parry 4, parry 6, and circle-6 ripostes on defense (avoiding high panic parries), "
            "disrupting withdrawn-arm marches in the middle third (false counterattacks / Attack-in-Preparation), "
            "breaking predictable single-tempo off-the-line rushes, and accelerating finishes from full lunge "
            "distance rather than collapsing into infighting at the opponent's back line."
        ),
    },
    {
        "name": "Natalie Kim",
        "handedness": "Right",
        "club": "Maximum Fencing Club",
        "age_categories": "Y14 / Cadet / Junior / Div I-A Women's Foil",
        "focus_areas": (
            "Tactical adaptability across age categories, strip-zone efficiency, and opponent-specific DE preparation."
        ),
    },
]

SCORE_PAIR_RE = re.compile(r"(\d+)\s*[-–:]\s*(\d+)")
RECENCY_RANK_PAREN_RE = re.compile(r"\s*\(\s*recency_rank\s*[:=]?\s*\d+\s*\)", re.IGNORECASE)
RECENCY_RANK_INLINE_RE = re.compile(r"\brecency_rank\s*[:=]?\s*\d+\b", re.IGNORECASE)


def sanitize_dossier_text(text: str) -> str:
    if not text or "recency_rank" not in text.lower():
        return text
    cleaned = RECENCY_RANK_PAREN_RE.sub("", text)
    cleaned = RECENCY_RANK_INLINE_RE.sub("", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\s+([,.;:!?])", r"\1", cleaned)
    return cleaned.strip()


def _sanitize_json_value(value: Any) -> Any:
    if isinstance(value, str):
        return sanitize_dossier_text(value)
    if isinstance(value, list):
        return [_sanitize_json_value(item) for item in value]
    if isinstance(value, dict):
        return {k: _sanitize_json_value(v) for k, v in value.items()}
    return value


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def parse_bout_outcome(
    final_score: Optional[str],
    touches_for: int,
    touches_against: int,
) -> Optional[str]:
    """Return 'W', 'L', or 'D'/None from explicit final score or touch tally."""
    if final_score:
        match = SCORE_PAIR_RE.search(final_score)
        if match:
            our_score = int(match.group(1))
            opp_score = int(match.group(2))
            if our_score > opp_score:
                return "W"
            if opp_score > our_score:
                return "L"
    if touches_for > touches_against:
        return "W"
    if touches_against > touches_for:
        return "L"
    return None


def compute_timeframe_start(timeframe: str, reference_date: Optional[date] = None) -> Optional[str]:
    today = reference_date or datetime.now(timezone.utc).date()
    tf = (timeframe or "all").lower()
    if tf == "7d":
        return (today - timedelta(days=7)).isoformat()
    if tf == "30d":
        return (today - timedelta(days=30)).isoformat()
    if tf == "90d":
        return (today - timedelta(days=90)).isoformat()
    if tf == "season":
        # USA Fencing competitive season begins August 1 each year.
        season_year = today.year if today.month >= 8 else today.year - 1
        return date(season_year, 8, 1).isoformat()
    return None


class FencingRepositoryProtocol(Protocol):
    def init_db(self) -> None: ...
    def create_user_session(
        self,
        *,
        session_id: str,
        email: str,
        name: str,
        picture: str,
        access_token: str,
        refresh_token: Optional[str],
        token_expires_at: Optional[str],
        scopes: str,
        expires_at: str,
    ) -> dict[str, Any]: ...
    def get_user_session(self, session_id: str) -> Optional[dict[str, Any]]: ...
    def update_user_session_tokens(
        self,
        session_id: str,
        *,
        access_token: str,
        token_expires_at: Optional[str],
        refresh_token: Optional[str] = None,
    ) -> None: ...
    def delete_user_session(self, session_id: str) -> None: ...
    def list_fencers(self) -> list[dict[str, Any]]: ...
    def get_fencer_by_id(self, fencer_id: int) -> Optional[dict[str, Any]]: ...
    def get_fencer_by_name(self, name: str) -> Optional[dict[str, Any]]: ...
    def create_fencer(
        self,
        *,
        name: str,
        handedness: str,
        weapon: str = "Women's Foil",
        club: str,
        age_categories: str,
        focus_areas: str,
        development_profile: str = "",
        notes_doc_url: str = "",
    ) -> dict[str, Any]: ...
    def delete_fencer(self, fencer_id: int) -> tuple[bool, str]: ...
    def list_fencer_notes(self, fencer_id: int, limit: int = 20) -> list[dict[str, Any]]: ...
    def add_fencer_note(
        self,
        fencer_id: int,
        *,
        source_type: str,
        source_label: str,
        extracted_notes: str,
    ) -> dict[str, Any]: ...
    def upsert_fencer_google_doc_note(
        self,
        fencer_id: int,
        *,
        source_label: str,
        extracted_notes: str,
        append_incremental: bool = False,
    ) -> dict[str, Any]: ...
    def delete_fencer_note(self, fencer_id: int, note_id: int) -> bool: ...
    def get_opponent_by_name(self, name: str) -> Optional[dict[str, Any]]: ...
    def get_or_create_opponent(self, name: str, handedness: str = "Right") -> dict[str, Any]: ...
    def list_opponents(self, query: str = "") -> list[dict[str, Any]]: ...
    def list_scouting_reports(
        self, query: str = "", fencer_name: Optional[str] = None
    ) -> list[dict[str, Any]]: ...
    def create_picker_session(
        self,
        *,
        session_id: str,
        user_session_id: str,
        user_email: str,
        picker_uri: str,
        poll_interval_ms: int,
        timeout_in_sec: int,
        metadata: dict[str, Any],
    ) -> dict[str, Any]: ...
    def get_picker_session(self, session_id: str) -> Optional[dict[str, Any]]: ...
    def mark_picker_session_queued(self, session_id: str, job_id: str) -> None: ...
    def create_job(
        self,
        *,
        user_email: str,
        metadata: dict[str, Any],
        status: str,
        status_detail: str,
        clip_count: int = 0,
        picker_session_id: Optional[str] = None,
        local_files: Optional[list[str]] = None,
    ) -> dict[str, Any]: ...
    def get_job(self, job_id: str) -> Optional[dict[str, Any]]: ...
    def list_jobs(self, limit: int = 40) -> list[dict[str, Any]]: ...
    def list_recoverable_stage2_job_ids(self) -> list[str]: ...
    def update_job(
        self,
        job_id: str,
        *,
        status: Optional[str] = None,
        status_detail: Optional[str] = None,
        error_message: Optional[str] = None,
        clear_error: bool = False,
        clip_count: Optional[int] = None,
        local_files: Optional[list[str]] = None,
        bout_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]: ...
    def delete_job(self, job_id: str) -> bool: ...
    def create_bout_from_analysis(
        self,
        *,
        job_id: Optional[str],
        metadata: dict[str, Any],
        clip_filenames: list[str],
        analysis: BoutAnalysisOutput,
    ) -> dict[str, Any]: ...
    def list_bouts(
        self,
        *,
        fencer_name: Optional[str] = None,
        opponent_query: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        needs_verification_only: bool = False,
    ) -> list[dict[str, Any]]: ...
    def get_bout(self, bout_id: str) -> Optional[dict[str, Any]]: ...
    def update_bout_metadata(self, bout_id: str, updates: dict[str, Any]) -> Optional[dict[str, Any]]: ...
    def update_bout_summary_sections(self, bout_id: str, summary_data: dict[str, Any]) -> Optional[dict[str, Any]]: ...
    def update_touch(self, bout_id: str, touch_id: int, updates: dict[str, Any]) -> Optional[dict[str, Any]]: ...
    def delete_bout(self, bout_id: str) -> bool: ...
    def update_bout_video_paths(self, bout_id: str, video_gcs_paths: list[str]) -> None: ...
    def get_dashboard_metrics(
        self,
        fencer_name: Optional[str] = None,
        timeframe: str = "all",
        opponent_handedness: Optional[str] = None,
        tournament: Optional[str] = None,
        bout_type: Optional[str] = None,
        bout_outcome: Optional[str] = None,
    ) -> dict[str, Any]: ...
    def get_opponent_dossier_row(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> Optional[dict[str, Any]]: ...
    def upsert_opponent_dossier(
        self, opponent_id: int, dossier: OpponentDossierOutput, fencer_name: str = ""
    ) -> dict[str, Any]: ...
    def delete_opponent_dossier(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> bool: ...
    def get_opponent_scouting_card(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> Optional[dict[str, Any]]: ...
    def list_bouts_for_opponent(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> list[dict[str, Any]]: ...
    def record_gemini_usage(self, record: dict[str, Any]) -> None: ...
    def get_usage_summary(self, limit: int = 50) -> dict[str, Any]: ...
    def update_fencer(self, fencer_id: int, updates: dict[str, Any]) -> Optional[dict[str, Any]]: ...
    def get_app_settings(self) -> dict[str, str]: ...
    def set_app_settings(self, updates: dict[str, Optional[str]]) -> dict[str, str]: ...


class SQLiteFencingRepository:
    """Clean SQLite repository using WAL mode; designed to swap cleanly to PostgreSQL/Firestore."""

    def __init__(self, db_path: Path, on_write: Optional[Any] = None) -> None:
        self.db_path = Path(db_path)
        self._on_write = on_write

    def set_on_write(self, callback: Optional[Any]) -> None:
        self._on_write = callback

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        if str(self.db_path) != ":memory:":
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False, timeout=15.0)
        conn.row_factory = sqlite3.Row
        had_changes = False
        try:
            conn.execute("PRAGMA foreign_keys = ON;")
            conn.execute("PRAGMA busy_timeout = 5000;")
            yield conn
            had_changes = conn.total_changes > 0
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        if had_changes and self._on_write is not None:
            self._on_write()

    def init_db(
        self,
        default_fencers: Optional[list[str]] = None,
        default_club: str = "Maximum Fencing Club",
        default_weapon: str = "Women's Foil",
    ) -> None:
        with self._connect() as conn:
            if str(self.db_path) != ":memory:":
                conn.execute("PRAGMA journal_mode = WAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS user_sessions (
                    id TEXT PRIMARY KEY,
                    email TEXT NOT NULL,
                    name TEXT NOT NULL,
                    picture TEXT NOT NULL DEFAULT '',
                    access_token TEXT NOT NULL,
                    refresh_token TEXT,
                    token_expires_at TEXT,
                    scopes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS fencers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    handedness TEXT NOT NULL DEFAULT 'Right',
                    weapon TEXT NOT NULL DEFAULT 'Women''s Foil',
                    club TEXT NOT NULL DEFAULT 'Maximum Fencing Club',
                    age_categories TEXT NOT NULL DEFAULT '',
                    focus_areas TEXT NOT NULL DEFAULT '',
                    development_profile TEXT NOT NULL DEFAULT '',
                    notes_doc_url TEXT NOT NULL DEFAULT '',
                    notes_doc_synced_at TEXT,
                    notes_doc_last_hash TEXT NOT NULL DEFAULT '',
                    notes_doc_last_text TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS fencer_notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    fencer_id INTEGER NOT NULL REFERENCES fencers(id) ON DELETE CASCADE,
                    source_type TEXT NOT NULL,
                    source_label TEXT NOT NULL DEFAULT '',
                    extracted_notes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS opponents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    handedness TEXT NOT NULL DEFAULT 'Right',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS opponent_dossiers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    opponent_id INTEGER NOT NULL REFERENCES opponents(id) ON DELETE CASCADE,
                    fencer_name TEXT NOT NULL DEFAULT '',
                    opponent_style_profile TEXT NOT NULL,
                    evolution_and_adjustments TEXT NOT NULL,
                    what_has_worked_json TEXT NOT NULL,
                    traps_to_avoid_json TEXT NOT NULL,
                    rematch_game_plan_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(opponent_id, fencer_name)
                );

                CREATE TABLE IF NOT EXISTS picker_sessions (
                    session_id TEXT PRIMARY KEY,
                    user_session_id TEXT NOT NULL,
                    user_email TEXT NOT NULL,
                    picker_uri TEXT NOT NULL,
                    poll_interval_ms INTEGER NOT NULL DEFAULT 3000,
                    timeout_in_sec INTEGER NOT NULL DEFAULT 1800,
                    media_items_set INTEGER NOT NULL DEFAULT 0,
                    metadata_json TEXT NOT NULL,
                    job_id TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS analysis_jobs (
                    id TEXT PRIMARY KEY,
                    picker_session_id TEXT,
                    user_email TEXT NOT NULL,
                    status TEXT NOT NULL,
                    status_detail TEXT NOT NULL,
                    error_message TEXT,
                    clip_count INTEGER NOT NULL DEFAULT 0,
                    metadata_json TEXT NOT NULL,
                    local_files_json TEXT NOT NULL DEFAULT '[]',
                    bout_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS bouts (
                    id TEXT PRIMARY KEY,
                    job_id TEXT,
                    fencer_name TEXT NOT NULL,
                    opponent_id INTEGER NOT NULL REFERENCES opponents(id) ON DELETE RESTRICT,
                    opponent_name TEXT NOT NULL,
                    opponent_handedness TEXT NOT NULL,
                    fencer_side TEXT NOT NULL,
                    visual_identifier TEXT,
                    tournament_event TEXT NOT NULL,
                    final_score TEXT,
                    bout_date TEXT NOT NULL,
                    clip_filenames_json TEXT NOT NULL DEFAULT '[]',
                    video_gcs_paths_json TEXT NOT NULL DEFAULT '[]',
                    bout_summary TEXT NOT NULL,
                    what_worked_json TEXT NOT NULL,
                    tactical_mistakes_json TEXT NOT NULL,
                    execution_errors_json TEXT NOT NULL,
                    opponent_adjustments_json TEXT NOT NULL,
                    key_turning_points_json TEXT NOT NULL DEFAULT '[]',
                    for_next_time_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_bouts_fencer_date ON bouts(fencer_name, bout_date DESC);
                CREATE INDEX IF NOT EXISTS idx_bouts_opponent ON bouts(opponent_id);
                CREATE INDEX IF NOT EXISTS idx_bouts_opponent_fencer ON bouts(opponent_id, fencer_name);

                CREATE TABLE IF NOT EXISTS touches (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    bout_id TEXT NOT NULL REFERENCES bouts(id) ON DELETE CASCADE,
                    touch_order INTEGER NOT NULL,
                    period INTEGER NOT NULL,
                    timestamp TEXT NOT NULL,
                    score_before TEXT,
                    strip_zone TEXT NOT NULL,
                    phase TEXT NOT NULL,
                    result TEXT NOT NULL,
                    error_type TEXT NOT NULL,
                    habit_tag TEXT NOT NULL,
                    action_type TEXT,
                    target_line TEXT,
                    opp_tendency TEXT,
                    action_summary TEXT NOT NULL,
                    needs_verification INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_touches_bout ON touches(bout_id, touch_order);

                CREATE TABLE IF NOT EXISTS gemini_usage (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    call_type TEXT NOT NULL,
                    model TEXT NOT NULL,
                    mode TEXT,
                    fps REAL,
                    clips INTEGER,
                    label TEXT NOT NULL DEFAULT '',
                    input_tokens INTEGER NOT NULL DEFAULT 0,
                    thought_tokens INTEGER NOT NULL DEFAULT 0,
                    tool_use_tokens INTEGER NOT NULL DEFAULT 0,
                    output_tokens INTEGER NOT NULL DEFAULT 0,
                    total_tokens INTEGER NOT NULL DEFAULT 0,
                    estimated_cost_usd REAL NOT NULL DEFAULT 0.0
                );

                CREATE INDEX IF NOT EXISTS idx_gemini_usage_created_at
                    ON gemini_usage(created_at DESC);

                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )
            existing_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(bouts)").fetchall()
            }
            if "key_turning_points_json" not in existing_cols:
                conn.execute(
                    "ALTER TABLE bouts ADD COLUMN key_turning_points_json TEXT NOT NULL DEFAULT '[]'"
                )
            if "for_next_time_json" not in existing_cols:
                conn.execute(
                    "ALTER TABLE bouts ADD COLUMN for_next_time_json TEXT NOT NULL DEFAULT '[]'"
                )

            touch_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(touches)").fetchall()
            }
            if "action_type" not in touch_cols:
                conn.execute("ALTER TABLE touches ADD COLUMN action_type TEXT")
            if "target_line" not in touch_cols:
                conn.execute("ALTER TABLE touches ADD COLUMN target_line TEXT")
            if "clip_index" not in touch_cols:
                conn.execute("ALTER TABLE touches ADD COLUMN clip_index INTEGER")

            # Migrate legacy single-per-opponent opponent_dossiers table to composite (opponent_id, fencer_name)
            dossier_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(opponent_dossiers)").fetchall()
            }
            if "fencer_name" not in dossier_cols:
                conn.executescript(
                    """
                    CREATE TABLE opponent_dossiers_v2 (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        opponent_id INTEGER NOT NULL REFERENCES opponents(id) ON DELETE CASCADE,
                        fencer_name TEXT NOT NULL DEFAULT '',
                        opponent_style_profile TEXT NOT NULL,
                        evolution_and_adjustments TEXT NOT NULL,
                        what_has_worked_json TEXT NOT NULL,
                        traps_to_avoid_json TEXT NOT NULL,
                        rematch_game_plan_json TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        UNIQUE(opponent_id, fencer_name)
                    );
                    INSERT INTO opponent_dossiers_v2 (
                        id, opponent_id, fencer_name, opponent_style_profile,
                        evolution_and_adjustments, what_has_worked_json,
                        traps_to_avoid_json, rematch_game_plan_json, updated_at
                    )
                    SELECT
                        d.id,
                        d.opponent_id,
                        COALESCE(
                            (
                                SELECT b.fencer_name
                                FROM bouts b
                                WHERE b.opponent_id = d.opponent_id
                                ORDER BY b.bout_date DESC, b.created_at DESC
                                LIMIT 1
                            ),
                            ''
                        ),
                        d.opponent_style_profile,
                        d.evolution_and_adjustments,
                        d.what_has_worked_json,
                        d.traps_to_avoid_json,
                        d.rematch_game_plan_json,
                        d.updated_at
                    FROM opponent_dossiers d;
                    DROP TABLE opponent_dossiers;
                    ALTER TABLE opponent_dossiers_v2 RENAME TO opponent_dossiers;
                    """
                )

            # Migrate legacy defending_half / attacking_half strip_zone values to own_half / opponent_half
            conn.execute("UPDATE touches SET strip_zone = 'own_half' WHERE strip_zone = 'defending_half'")
            conn.execute("UPDATE touches SET strip_zone = 'opponent_half' WHERE strip_zone = 'attacking_half'")

            # Strip any legacy internal recency_rank references from existing scouting reports
            dossier_rows = conn.execute(
                """
                SELECT id, opponent_style_profile, evolution_and_adjustments,
                       what_has_worked_json, traps_to_avoid_json, rematch_game_plan_json
                FROM opponent_dossiers
                """
            ).fetchall()
            for row in dossier_rows:
                raw_values = [
                    row["opponent_style_profile"] or "",
                    row["evolution_and_adjustments"] or "",
                    row["what_has_worked_json"] or "[]",
                    row["traps_to_avoid_json"] or "[]",
                    row["rematch_game_plan_json"] or "[]",
                ]
                if not any("recency_rank" in val.lower() for val in raw_values):
                    continue
                clean_profile = sanitize_dossier_text(raw_values[0])
                clean_evolution = sanitize_dossier_text(raw_values[1])
                clean_worked = json.dumps(_sanitize_json_value(json.loads(raw_values[2])))
                clean_traps = json.dumps(_sanitize_json_value(json.loads(raw_values[3])))
                clean_plan = json.dumps(_sanitize_json_value(json.loads(raw_values[4])))
                conn.execute(
                    """
                    UPDATE opponent_dossiers
                    SET opponent_style_profile = ?,
                        evolution_and_adjustments = ?,
                        what_has_worked_json = ?,
                        traps_to_avoid_json = ?,
                        rematch_game_plan_json = ?
                    WHERE id = ?
                    """,
                    (clean_profile, clean_evolution, clean_worked, clean_traps, clean_plan, row["id"]),
                )

            fencer_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(fencers)").fetchall()
            }
            if "weapon" not in fencer_cols:
                conn.execute(
                    "ALTER TABLE fencers ADD COLUMN weapon TEXT NOT NULL DEFAULT 'Women''s Foil'"
                )
            if "development_profile" not in fencer_cols:
                conn.execute(
                    "ALTER TABLE fencers ADD COLUMN development_profile TEXT NOT NULL DEFAULT ''"
                )
            if "notes_doc_url" not in fencer_cols:
                conn.execute(
                    "ALTER TABLE fencers ADD COLUMN notes_doc_url TEXT NOT NULL DEFAULT ''"
                )
            if "notes_doc_synced_at" not in fencer_cols:
                conn.execute(
                    "ALTER TABLE fencers ADD COLUMN notes_doc_synced_at TEXT"
                )
            if "notes_doc_last_hash" not in fencer_cols:
                conn.execute(
                    "ALTER TABLE fencers ADD COLUMN notes_doc_last_hash TEXT NOT NULL DEFAULT ''"
                )
            if "notes_doc_last_text" not in fencer_cols:
                conn.execute(
                    "ALTER TABLE fencers ADD COLUMN notes_doc_last_text TEXT NOT NULL DEFAULT ''"
                )

            # Deduplicate any legacy repeated google_doc note rows, keeping only the latest per fencer
            conn.execute(
                """
                DELETE FROM fencer_notes
                WHERE source_type = 'google_doc'
                  AND id NOT IN (
                      SELECT MAX(id)
                      FROM fencer_notes
                      WHERE source_type = 'google_doc'
                      GROUP BY fencer_id
                  )
                """
            )

            bout_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(bouts)").fetchall()
            }
            if "video_gcs_paths_json" not in bout_cols:
                conn.execute(
                    "ALTER TABLE bouts ADD COLUMN video_gcs_paths_json TEXT NOT NULL DEFAULT '[]'"
                )

            now = utcnow_iso()
            existing_fencer_count = int(
                conn.execute("SELECT COUNT(*) FROM fencers").fetchone()[0]
            )
            seed_by_name = {s["name"].lower(): s for s in DEFAULT_FENCER_SEEDS}
            if existing_fencer_count == 0:
                names_to_seed = (
                    [n.strip() for n in default_fencers if n.strip()]
                    if default_fencers is not None
                    else [s["name"] for s in DEFAULT_FENCER_SEEDS]
                )
                for name in names_to_seed:
                    seed = seed_by_name.get(name.lower())
                    if seed:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO fencers (name, handedness, weapon, club, age_categories, focus_areas, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                seed["name"],
                                seed["handedness"],
                                "Women's Foil",
                                seed["club"],
                                seed["age_categories"],
                                seed["focus_areas"],
                                now,
                            ),
                        )
                    else:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO fencers (name, handedness, weapon, club, age_categories, focus_areas, created_at)
                            VALUES (?, 'Right', ?, ?, ?, '', ?)
                            """,
                            (name, default_weapon, default_club, default_weapon, now),
                        )

            default_notes_docs = {
                "natalie kim": "https://docs.google.com/document/d/1-i4glXWd-f4TMTUaPRQ7pnKPHSMWIDJQeTF1ndlPJx8/edit",
                "rylie kim": "https://docs.google.com/document/d/139S9TT-Iqck0qkeJri0tMkC9qEpHBjG_JOqml-M_ftA/edit",
            }
            for fencer_lower, doc_url in default_notes_docs.items():
                conn.execute(
                    """
                    UPDATE fencers
                    SET notes_doc_url = ?
                    WHERE LOWER(name) = ? AND COALESCE(TRIM(notes_doc_url), '') = ''
                    """,
                    (doc_url, fencer_lower),
                )

    def seed_extra_fencers(
        self,
        names: list[str],
        *,
        default_club: str = "Maximum Fencing Club",
        default_weapon: str = "Women's Foil",
    ) -> None:
        now = utcnow_iso()
        with self._connect() as conn:
            for raw_name in names:
                name = raw_name.strip()
                if not name:
                    continue
                conn.execute(
                    """
                    INSERT OR IGNORE INTO fencers (name, handedness, weapon, club, age_categories, focus_areas, created_at)
                    VALUES (?, 'Right', ?, ?, ?, '', ?)
                    """,
                    (name, default_weapon, default_club, default_weapon, now),
                )

    # --- User Sessions ---

    def create_user_session(
        self,
        *,
        session_id: str,
        email: str,
        name: str,
        picture: str,
        access_token: str,
        refresh_token: Optional[str],
        token_expires_at: Optional[str],
        scopes: str,
        expires_at: str,
    ) -> dict[str, Any]:
        now = utcnow_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO user_sessions (
                    id, email, name, picture, access_token, refresh_token,
                    token_expires_at, scopes, created_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    session_id,
                    email.lower(),
                    name,
                    picture,
                    access_token,
                    refresh_token,
                    token_expires_at,
                    scopes,
                    now,
                    expires_at,
                ),
            )
            row = conn.execute("SELECT * FROM user_sessions WHERE id = ?", (session_id,)).fetchone()
            return dict(row)

    def get_user_session(self, session_id: str) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM user_sessions WHERE id = ?", (session_id,)).fetchone()
            return dict(row) if row else None

    def update_user_session_tokens(
        self,
        session_id: str,
        *,
        access_token: str,
        token_expires_at: Optional[str],
        refresh_token: Optional[str] = None,
    ) -> None:
        with self._connect() as conn:
            if refresh_token:
                conn.execute(
                    """
                    UPDATE user_sessions
                    SET access_token = ?, token_expires_at = ?, refresh_token = ?
                    WHERE id = ?
                    """,
                    (access_token, token_expires_at, refresh_token, session_id),
                )
            else:
                conn.execute(
                    """
                    UPDATE user_sessions
                    SET access_token = ?, token_expires_at = ?
                    WHERE id = ?
                    """,
                    (access_token, token_expires_at, session_id),
                )

    def delete_user_session(self, session_id: str) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM user_sessions WHERE id = ?", (session_id,))

    # --- Fencers ---

    def list_fencers(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM fencers ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]

    def get_fencer_by_id(self, fencer_id: int) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM fencers WHERE id = ?", (fencer_id,)).fetchone()
            return dict(row) if row else None

    def get_fencer_by_name(self, name: str) -> Optional[dict[str, Any]]:
        cleaned = name.strip()
        if not cleaned:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM fencers WHERE LOWER(name) = LOWER(?)",
                (cleaned,),
            ).fetchone()
            if row:
                return dict(row)
            # Match first name alias (e.g. "Rylie" -> "Rylie Kim") when unambiguous
            rows = conn.execute(
                "SELECT * FROM fencers WHERE LOWER(name) LIKE LOWER(?)",
                (f"{cleaned} %",),
            ).fetchall()
            if len(rows) == 1:
                return dict(rows[0])
            return None

    def create_fencer(
        self,
        *,
        name: str,
        handedness: str,
        weapon: str = "Women's Foil",
        club: str,
        age_categories: str,
        focus_areas: str,
        development_profile: str = "",
        notes_doc_url: str = "",
    ) -> dict[str, Any]:
        now = utcnow_iso()
        cleaned = name.strip()
        clean_weapon = weapon.strip() if weapon.strip() in {"Women's Foil", "Men's Foil"} else "Women's Foil"
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT * FROM fencers WHERE LOWER(name) = LOWER(?)",
                (cleaned,),
            ).fetchone()
            if existing:
                return dict(existing)
            cursor = conn.execute(
                """
                INSERT INTO fencers (
                    name, handedness, weapon, club, age_categories, focus_areas,
                    development_profile, notes_doc_url, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cleaned,
                    handedness,
                    clean_weapon,
                    club.strip(),
                    age_categories.strip(),
                    focus_areas.strip(),
                    development_profile.strip(),
                    notes_doc_url.strip(),
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM fencers WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return dict(row)

    def update_fencer(self, fencer_id: int, updates: dict[str, Any]) -> Optional[dict[str, Any]]:
        allowed = {
            "handedness",
            "weapon",
            "club",
            "age_categories",
            "focus_areas",
            "development_profile",
            "notes_doc_url",
            "notes_doc_synced_at",
            "notes_doc_last_hash",
            "notes_doc_last_text",
        }
        set_clauses: list[str] = []
        params: list[Any] = []
        for field_name, val in updates.items():
            if field_name not in allowed or val is None:
                continue
            cleaned = val.strip() if isinstance(val, str) else val
            set_clauses.append(f"{field_name} = ?")
            params.append(cleaned)
        with self._connect() as conn:
            existing = conn.execute("SELECT * FROM fencers WHERE id = ?", (fencer_id,)).fetchone()
            if not existing:
                return None
            if set_clauses:
                params.append(fencer_id)
                conn.execute(
                    f"UPDATE fencers SET {', '.join(set_clauses)} WHERE id = ?",
                    params,
                )
            row = conn.execute("SELECT * FROM fencers WHERE id = ?", (fencer_id,)).fetchone()
            return dict(row) if row else None

    def delete_fencer(self, fencer_id: int) -> tuple[bool, str]:
        with self._connect() as conn:
            existing = conn.execute("SELECT * FROM fencers WHERE id = ?", (fencer_id,)).fetchone()
            if not existing:
                return False, "Fencer not found."
            total_fencers = int(conn.execute("SELECT COUNT(*) FROM fencers").fetchone()[0])
            if total_fencers <= 1:
                return False, "Cannot delete the last remaining fencer."
            bout_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM bouts WHERE LOWER(fencer_name) = LOWER(?)",
                    (existing["name"],),
                ).fetchone()[0]
            )
            if bout_count > 0:
                return (
                    False,
                    f"Cannot delete {existing['name']} while {bout_count} bout(s) are logged under their name.",
                )
            conn.execute("DELETE FROM fencers WHERE id = ?", (fencer_id,))
            return True, ""

    def list_fencer_notes(self, fencer_id: int, limit: int = 20) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM fencer_notes
                WHERE fencer_id = ?
                ORDER BY created_at DESC, id DESC
                LIMIT ?
                """,
                (fencer_id, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def add_fencer_note(
        self,
        fencer_id: int,
        *,
        source_type: str,
        source_label: str,
        extracted_notes: str,
    ) -> dict[str, Any]:
        now = utcnow_iso()
        with self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO fencer_notes (fencer_id, source_type, source_label, extracted_notes, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (fencer_id, source_type.strip(), source_label.strip(), extracted_notes.strip(), now),
            )
            row = conn.execute("SELECT * FROM fencer_notes WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return dict(row)

    def upsert_fencer_google_doc_note(
        self,
        fencer_id: int,
        *,
        source_label: str,
        extracted_notes: str,
        append_incremental: bool = False,
    ) -> dict[str, Any]:
        now = utcnow_iso()
        clean_notes = extracted_notes.strip()
        with self._connect() as conn:
            existing = conn.execute(
                """
                SELECT id, extracted_notes FROM fencer_notes
                WHERE fencer_id = ? AND source_type = 'google_doc'
                ORDER BY id DESC
                LIMIT 1
                """,
                (fencer_id,),
            ).fetchone()
            if existing:
                prior = (existing["extracted_notes"] or "").strip()
                if append_incremental and prior and clean_notes and clean_notes not in prior:
                    combined = f"### Update ({now[:10]})\n{clean_notes}\n\n{prior}"
                else:
                    combined = clean_notes or prior
                conn.execute(
                    """
                    UPDATE fencer_notes
                    SET source_label = ?, extracted_notes = ?, created_at = ?
                    WHERE id = ?
                    """,
                    (source_label.strip(), combined, now, existing["id"]),
                )
                row = conn.execute("SELECT * FROM fencer_notes WHERE id = ?", (existing["id"],)).fetchone()
                return dict(row)
            cursor = conn.execute(
                """
                INSERT INTO fencer_notes (fencer_id, source_type, source_label, extracted_notes, created_at)
                VALUES (?, 'google_doc', ?, ?, ?)
                """,
                (fencer_id, source_label.strip(), clean_notes, now),
            )
            row = conn.execute("SELECT * FROM fencer_notes WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return dict(row)

    def delete_fencer_note(self, fencer_id: int, note_id: int) -> bool:
        with self._connect() as conn:
            cursor = conn.execute(
                "DELETE FROM fencer_notes WHERE id = ? AND fencer_id = ?",
                (note_id, fencer_id),
            )
            return cursor.rowcount > 0

    # --- Opponents ---

    def get_opponent_by_name(self, name: str) -> Optional[dict[str, Any]]:
        cleaned = " ".join((name or "").strip().split())
        if not cleaned:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM opponents WHERE LOWER(name) = LOWER(?)",
                (cleaned,),
            ).fetchone()
            return dict(row) if row else None

    def get_or_create_opponent(self, name: str, handedness: str = "Right") -> dict[str, Any]:
        cleaned = " ".join(name.strip().split())
        now = utcnow_iso()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM opponents WHERE LOWER(name) = LOWER(?)",
                (cleaned,),
            ).fetchone()
            if row:
                if handedness in ("Right", "Left") and row["handedness"] != handedness:
                    conn.execute(
                        "UPDATE opponents SET handedness = ?, updated_at = ? WHERE id = ?",
                        (handedness, now, row["id"]),
                    )
                    row = conn.execute("SELECT * FROM opponents WHERE id = ?", (row["id"],)).fetchone()
                return dict(row)
            cursor = conn.execute(
                """
                INSERT INTO opponents (name, handedness, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (cleaned, handedness if handedness in ("Right", "Left") else "Right", now, now),
            )
            row = conn.execute("SELECT * FROM opponents WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return dict(row)

    @staticmethod
    def _summarize_h2h_bouts(bouts: list[sqlite3.Row]) -> dict[str, Any]:
        wins = 0
        losses = 0
        draws = 0
        pool_wins = 0
        pool_losses = 0
        pool_draws = 0
        de_wins = 0
        de_losses = 0
        de_draws = 0
        for b in bouts:
            outcome = parse_bout_outcome(b["final_score"], b["touches_for"] or 0, b["touches_against"] or 0)
            is_pool = bool(re.search(r"\bpools?\b", b["tournament_event"] or "", re.IGNORECASE))
            if outcome == "W":
                wins += 1
                if is_pool:
                    pool_wins += 1
                else:
                    de_wins += 1
            elif outcome == "L":
                losses += 1
                if is_pool:
                    pool_losses += 1
                else:
                    de_losses += 1
            else:
                draws += 1
                if is_pool:
                    pool_draws += 1
                else:
                    de_draws += 1
        last_bout = bouts[0] if bouts else None
        return {
            "bouts_count": len(bouts),
            "wins": wins,
            "losses": losses,
            "draws": draws,
            "record_label": f"{wins}-{losses}" + (f"-{draws}" if draws else ""),
            "pool_record_label": f"{pool_wins}-{pool_losses}" + (f"-{pool_draws}" if pool_draws else ""),
            "de_record_label": f"{de_wins}-{de_losses}" + (f"-{de_draws}" if de_draws else ""),
            "last_bout_date": last_bout["bout_date"] if last_bout else None,
            "last_tournament": last_bout["tournament_event"] if last_bout else None,
        }

    def _compute_h2h_for_opponent(
        self, conn: sqlite3.Connection, opponent_id: int, fencer_name: Optional[str] = None
    ) -> dict[str, Any]:
        cleaned_fencer = (fencer_name or "").strip()
        if cleaned_fencer and cleaned_fencer.lower() != "all":
            bouts = conn.execute(
                """
                SELECT b.id, b.final_score, b.bout_date, b.tournament_event,
                       SUM(CASE WHEN t.result = 'touch_for' THEN 1 ELSE 0 END) AS touches_for,
                       SUM(CASE WHEN t.result = 'touch_against' THEN 1 ELSE 0 END) AS touches_against
                FROM bouts b
                LEFT JOIN touches t ON t.bout_id = b.id
                WHERE b.opponent_id = ? AND LOWER(b.fencer_name) = LOWER(?)
                GROUP BY b.id
                ORDER BY b.bout_date DESC, b.created_at DESC
                """,
                (opponent_id, cleaned_fencer),
            ).fetchall()
        else:
            bouts = conn.execute(
                """
                SELECT b.id, b.final_score, b.bout_date, b.tournament_event,
                       SUM(CASE WHEN t.result = 'touch_for' THEN 1 ELSE 0 END) AS touches_for,
                       SUM(CASE WHEN t.result = 'touch_against' THEN 1 ELSE 0 END) AS touches_against
                FROM bouts b
                LEFT JOIN touches t ON t.bout_id = b.id
                WHERE b.opponent_id = ?
                GROUP BY b.id
                ORDER BY b.bout_date DESC, b.created_at DESC
                """,
                (opponent_id,),
            ).fetchall()
        return self._summarize_h2h_bouts(bouts)

    def _compute_h2h_bulk(
        self, conn: sqlite3.Connection, opponent_ids: list[int], *, by_fencer: bool = False
    ) -> dict[Any, dict[str, Any]]:
        """Batch H2H computation in a single SQL query to avoid N+1 loops."""
        if not opponent_ids:
            return {}
        unique_ids = sorted(set(opponent_ids))
        placeholders = ",".join("?" for _ in unique_ids)
        rows = conn.execute(
            f"""
            SELECT b.id, b.opponent_id, b.fencer_name, b.final_score, b.bout_date, b.tournament_event,
                   SUM(CASE WHEN t.result = 'touch_for' THEN 1 ELSE 0 END) AS touches_for,
                   SUM(CASE WHEN t.result = 'touch_against' THEN 1 ELSE 0 END) AS touches_against
            FROM bouts b
            LEFT JOIN touches t ON t.bout_id = b.id
            WHERE b.opponent_id IN ({placeholders})
            GROUP BY b.id
            ORDER BY b.bout_date DESC, b.created_at DESC
            """,
            unique_ids,
        ).fetchall()

        grouped: dict[Any, list[sqlite3.Row]] = {}
        for r in rows:
            opp_id = r["opponent_id"]
            if by_fencer:
                f_key = (r["fencer_name"] or "").strip().lower()
                grouped.setdefault((opp_id, f_key), []).append(r)
                grouped.setdefault((opp_id, ""), []).append(r)
            else:
                grouped.setdefault(opp_id, []).append(r)

        return {k: self._summarize_h2h_bouts(v) for k, v in grouped.items()}

    def list_opponents(self, query: str = "") -> list[dict[str, Any]]:
        cleaned = query.strip()
        with self._connect() as conn:
            if cleaned:
                rows = conn.execute(
                    """
                    SELECT o.*,
                           (SELECT d.id FROM opponent_dossiers d WHERE d.opponent_id = o.id ORDER BY d.updated_at DESC LIMIT 1) AS dossier_id,
                           (SELECT d.opponent_style_profile FROM opponent_dossiers d WHERE d.opponent_id = o.id ORDER BY d.updated_at DESC LIMIT 1) AS opponent_style_profile,
                           (SELECT d.updated_at FROM opponent_dossiers d WHERE d.opponent_id = o.id ORDER BY d.updated_at DESC LIMIT 1) AS dossier_updated_at
                    FROM opponents o
                    WHERE LOWER(o.name) LIKE LOWER(?)
                    ORDER BY o.updated_at DESC, o.name ASC
                    """,
                    (f"%{cleaned}%",),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT o.*,
                           (SELECT d.id FROM opponent_dossiers d WHERE d.opponent_id = o.id ORDER BY d.updated_at DESC LIMIT 1) AS dossier_id,
                           (SELECT d.opponent_style_profile FROM opponent_dossiers d WHERE d.opponent_id = o.id ORDER BY d.updated_at DESC LIMIT 1) AS opponent_style_profile,
                           (SELECT d.updated_at FROM opponent_dossiers d WHERE d.opponent_id = o.id ORDER BY d.updated_at DESC LIMIT 1) AS dossier_updated_at
                    FROM opponents o
                    ORDER BY o.updated_at DESC, o.name ASC
                    """
                ).fetchall()
            h2h_map = self._compute_h2h_bulk(conn, [r["id"] for r in rows], by_fencer=False)
            empty_h2h = self._summarize_h2h_bouts([])
            results: list[dict[str, Any]] = []
            for row in rows:
                h2h = h2h_map.get(row["id"], empty_h2h)
                results.append(
                    {
                        "id": row["id"],
                        "name": row["name"],
                        "handedness": row["handedness"],
                        "has_dossier": row["dossier_id"] is not None,
                        "style_preview": row["opponent_style_profile"] or "",
                        "dossier_updated_at": row["dossier_updated_at"],
                        **h2h,
                    }
                )
            return results

    def list_scouting_reports(
        self, query: str = "", fencer_name: Optional[str] = None
    ) -> list[dict[str, Any]]:
        cleaned_q = query.strip()
        cleaned_fencer = (fencer_name or "").strip()
        clauses: list[str] = []
        params: list[Any] = []
        if cleaned_q:
            clauses.append("LOWER(o.name) LIKE LOWER(?)")
            params.append(f"%{cleaned_q}%")
        if cleaned_fencer and cleaned_fencer.lower() != "all":
            clauses.append("LOWER(d.fencer_name) = LOWER(?)")
            params.append(cleaned_fencer)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT o.id, o.name, o.handedness,
                       d.id AS dossier_id, d.fencer_name, d.opponent_style_profile,
                       d.updated_at AS dossier_updated_at
                FROM opponent_dossiers d
                JOIN opponents o ON o.id = d.opponent_id
                {where_sql}
                ORDER BY o.name ASC, d.fencer_name ASC
                """,
                params,
            ).fetchall()
            h2h_map = self._compute_h2h_bulk(conn, [r["id"] for r in rows], by_fencer=True)
            empty_h2h = self._summarize_h2h_bouts([])
            results: list[dict[str, Any]] = []
            for row in rows:
                f_name = (row["fencer_name"] or "").strip()
                h2h = h2h_map.get((row["id"], f_name.lower()), empty_h2h)
                results.append(
                    {
                        "id": row["id"],
                        "name": row["name"],
                        "handedness": row["handedness"],
                        "fencer_name": f_name,
                        "has_dossier": True,
                        "style_preview": row["opponent_style_profile"] or "",
                        "dossier_updated_at": row["dossier_updated_at"],
                        **h2h,
                    }
                )
            return results

    # --- Picker Sessions & Jobs ---

    def create_picker_session(
        self,
        *,
        session_id: str,
        user_session_id: str,
        user_email: str,
        picker_uri: str,
        poll_interval_ms: int,
        timeout_in_sec: int,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        now = utcnow_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO picker_sessions (
                    session_id, user_session_id, user_email, picker_uri,
                    poll_interval_ms, timeout_in_sec, media_items_set,
                    metadata_json, job_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, ?)
                """,
                (
                    session_id,
                    user_session_id,
                    user_email,
                    picker_uri,
                    poll_interval_ms,
                    timeout_in_sec,
                    json.dumps(metadata),
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM picker_sessions WHERE session_id = ?",
                (session_id,),
            ).fetchone()
            return self._row_to_picker_session(row)

    def get_picker_session(self, session_id: str) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM picker_sessions WHERE session_id = ?",
                (session_id,),
            ).fetchone()
            return self._row_to_picker_session(row) if row else None

    def mark_picker_session_queued(self, session_id: str, job_id: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE picker_sessions SET media_items_set = 1, job_id = ? WHERE session_id = ?",
                (job_id, session_id),
            )

    def _row_to_picker_session(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "session_id": row["session_id"],
            "user_session_id": row["user_session_id"],
            "user_email": row["user_email"],
            "picker_uri": row["picker_uri"],
            "poll_interval_ms": row["poll_interval_ms"],
            "timeout_in_sec": row["timeout_in_sec"],
            "media_items_set": bool(row["media_items_set"]),
            "metadata": json.loads(row["metadata_json"]),
            "job_id": row["job_id"],
            "created_at": row["created_at"],
        }

    def create_job(
        self,
        *,
        user_email: str,
        metadata: dict[str, Any],
        status: str,
        status_detail: str,
        clip_count: int = 0,
        picker_session_id: Optional[str] = None,
        local_files: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        job_id = str(uuid.uuid4())
        now = utcnow_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO analysis_jobs (
                    id, picker_session_id, user_email, status, status_detail,
                    error_message, clip_count, metadata_json, local_files_json,
                    bout_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?)
                """,
                (
                    job_id,
                    picker_session_id,
                    user_email,
                    status,
                    status_detail,
                    clip_count,
                    json.dumps(metadata),
                    json.dumps(local_files or []),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM analysis_jobs WHERE id = ?", (job_id,)).fetchone()
            return self._row_to_job(row)

    def get_job(self, job_id: str) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM analysis_jobs WHERE id = ?", (job_id,)).fetchone()
            return self._row_to_job(row) if row else None

    def list_jobs(self, limit: int = 40) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT j.*, b.opponent_id
                FROM analysis_jobs j
                LEFT JOIN bouts b ON b.id = j.bout_id
                ORDER BY j.created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [self._row_to_job(r) for r in rows]

    def list_recoverable_stage2_job_ids(self) -> list[str]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id FROM analysis_jobs
                WHERE status IN ('downloaded', 'compressing', 'analyzing', 'updating_dossier')
                ORDER BY created_at ASC
                """
            ).fetchall()
            return [r["id"] for r in rows]

    def update_job(
        self,
        job_id: str,
        *,
        status: Optional[str] = None,
        status_detail: Optional[str] = None,
        error_message: Optional[str] = None,
        clear_error: bool = False,
        clip_count: Optional[int] = None,
        local_files: Optional[list[str]] = None,
        bout_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        updates: list[str] = ["updated_at = ?"]
        params: list[Any] = [utcnow_iso()]
        if status is not None:
            updates.append("status = ?")
            params.append(status)
        if status_detail is not None:
            updates.append("status_detail = ?")
            params.append(status_detail)
        if clear_error:
            updates.append("error_message = NULL")
        elif error_message is not None:
            updates.append("error_message = ?")
            params.append(error_message)
        if clip_count is not None:
            updates.append("clip_count = ?")
            params.append(clip_count)
        if local_files is not None:
            updates.append("local_files_json = ?")
            params.append(json.dumps(local_files))
        if bout_id is not None:
            updates.append("bout_id = ?")
            params.append(bout_id)

        params.append(job_id)
        with self._connect() as conn:
            conn.execute(
                f"UPDATE analysis_jobs SET {', '.join(updates)} WHERE id = ?",
                params,
            )
            row = conn.execute(
                """
                SELECT j.*, b.opponent_id
                FROM analysis_jobs j
                LEFT JOIN bouts b ON b.id = j.bout_id
                WHERE j.id = ?
                """,
                (job_id,),
            ).fetchone()
            return self._row_to_job(row) if row else None

    def delete_job(self, job_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM analysis_jobs WHERE id = ?", (job_id,))
            return cur.rowcount > 0

    def _row_to_job(self, row: sqlite3.Row) -> dict[str, Any]:
        keys = row.keys()
        local_files = json.loads(row["local_files_json"] or "[]")
        return {
            "id": row["id"],
            "picker_session_id": row["picker_session_id"],
            "user_email": row["user_email"],
            "status": row["status"],
            "status_detail": row["status_detail"],
            "error_message": row["error_message"],
            "clip_count": row["clip_count"],
            "metadata": json.loads(row["metadata_json"]),
            "local_files": local_files,
            "can_retry": row["status"] == "failed" and len(local_files) > 0,
            "bout_id": row["bout_id"],
            "opponent_id": row["opponent_id"] if "opponent_id" in keys else None,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    # --- Bouts & Touches ---

    def create_bout_from_analysis(
        self,
        *,
        job_id: Optional[str],
        metadata: dict[str, Any],
        clip_filenames: list[str],
        analysis: BoutAnalysisOutput,
    ) -> dict[str, Any]:
        opponent = self.get_or_create_opponent(
            metadata["opponent_name"],
            metadata.get("opponent_handedness", "Right"),
        )
        bout_id = str(uuid.uuid4())
        now = utcnow_iso()
        bout_date = (metadata.get("bout_date") or "").strip() or datetime.now(timezone.utc).date().isoformat()

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO bouts (
                    id, job_id, fencer_name, opponent_id, opponent_name,
                    opponent_handedness, fencer_side, visual_identifier,
                    tournament_event, final_score, bout_date, clip_filenames_json,
                    bout_summary, what_worked_json, tactical_mistakes_json,
                    execution_errors_json, opponent_adjustments_json,
                    key_turning_points_json, for_next_time_json,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    bout_id,
                    job_id,
                    metadata["fencer_name"].strip(),
                    opponent["id"],
                    opponent["name"],
                    opponent["handedness"],
                    metadata.get("fencer_side", "Left"),
                    metadata.get("visual_identifier"),
                    metadata["tournament_event"].strip(),
                    metadata.get("final_score"),
                    bout_date,
                    json.dumps(clip_filenames),
                    analysis.bout_summary,
                    json.dumps(analysis.what_worked),
                    json.dumps(analysis.tactical_mistakes),
                    json.dumps(analysis.execution_errors),
                    json.dumps(analysis.opponent_adjustments),
                    json.dumps(analysis.key_turning_points),
                    json.dumps(analysis.for_next_time),
                    now,
                    now,
                ),
            )
            for idx, touch in enumerate(analysis.touches, start=1):
                conn.execute(
                    """
                    INSERT INTO touches (
                        bout_id, touch_order, period, clip_index, timestamp, score_before,
                        strip_zone, phase, result, error_type, habit_tag,
                        action_type, target_line,
                        opp_tendency, action_summary, needs_verification, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        bout_id,
                        idx,
                        touch.period,
                        touch.clip_index,
                        touch.timestamp,
                        touch.score_before,
                        touch.strip_zone.value,
                        touch.phase.value,
                        touch.result.value,
                        touch.error_type.value,
                        touch.habit_tag.value,
                        touch.action_type.value if touch.action_type else None,
                        touch.target_line.value if touch.target_line else None,
                        touch.opp_tendency,
                        touch.action_summary,
                        1 if touch.needs_verification else 0,
                        now,
                    ),
                )
            conn.execute(
                "UPDATE opponents SET updated_at = ? WHERE id = ?",
                (now, opponent["id"]),
            )
        return self.get_bout(bout_id)  # type: ignore[return-value]

    def list_bouts(
        self,
        *,
        fencer_name: Optional[str] = None,
        opponent_query: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        needs_verification_only: bool = False,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if fencer_name and fencer_name.lower() != "all":
            clauses.append("LOWER(b.fencer_name) = LOWER(?)")
            params.append(fencer_name.strip())
        if opponent_query and opponent_query.strip():
            clauses.append("LOWER(b.opponent_name) LIKE LOWER(?)")
            params.append(f"%{opponent_query.strip()}%")
        if date_from and date_from.strip():
            clauses.append("b.bout_date >= ?")
            params.append(date_from.strip())
        if date_to and date_to.strip():
            clauses.append("b.bout_date <= ?")
            params.append(date_to.strip())

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        having_sql = "HAVING verification_count > 0" if needs_verification_only else ""

        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT b.id, b.job_id, b.fencer_name, b.opponent_id, b.opponent_name,
                       b.opponent_handedness, b.fencer_side, b.visual_identifier,
                       b.tournament_event, b.final_score, b.bout_date,
                       b.clip_filenames_json, b.video_gcs_paths_json, b.bout_summary,
                       b.created_at, b.updated_at,
                       COUNT(t.id) AS touch_count,
                       SUM(CASE WHEN t.result = 'touch_for' THEN 1 ELSE 0 END) AS touches_for,
                       SUM(CASE WHEN t.result = 'touch_against' THEN 1 ELSE 0 END) AS touches_against,
                       SUM(CASE WHEN t.needs_verification = 1 THEN 1 ELSE 0 END) AS verification_count,
                       SUM(CASE WHEN t.error_type IN ('tactical', 'both') THEN 1 ELSE 0 END) AS tactical_touch_errors,
                       SUM(CASE WHEN t.error_type IN ('execution', 'both') THEN 1 ELSE 0 END) AS execution_touch_errors
                FROM bouts b
                LEFT JOIN touches t ON t.bout_id = b.id
                {where_sql}
                GROUP BY b.id
                {having_sql}
                ORDER BY b.bout_date DESC, b.created_at DESC
                """,
                params,
            ).fetchall()
            results: list[dict[str, Any]] = []
            for r in rows:
                item = self._row_to_bout_summary(r)
                results.append(item)
            return results

    def get_bout(self, bout_id: str) -> Optional[dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM bouts WHERE id = ?", (bout_id,)).fetchone()
            if not row:
                return None
            touches_rows = conn.execute(
                "SELECT * FROM touches WHERE bout_id = ? ORDER BY touch_order ASC, id ASC",
                (bout_id,),
            ).fetchall()
            touches = [self._row_to_touch(t) for t in touches_rows]
            touches_for = sum(1 for t in touches if t["result"] == "touch_for")
            touches_against = sum(1 for t in touches if t["result"] == "touch_against")
            verification_count = sum(1 for t in touches if t["needs_verification"])
            tactical_touch_errors = sum(
                1 for t in touches if t["error_type"] in ("tactical", "both")
            )
            execution_touch_errors = sum(
                1 for t in touches if t["error_type"] in ("execution", "both")
            )
            video_gcs_paths = json.loads(
                (row["video_gcs_paths_json"] if "video_gcs_paths_json" in row.keys() else "[]") or "[]"
            )
            return {
                "id": row["id"],
                "job_id": row["job_id"],
                "fencer_name": row["fencer_name"],
                "opponent_id": row["opponent_id"],
                "opponent_name": row["opponent_name"],
                "opponent_handedness": row["opponent_handedness"],
                "fencer_side": row["fencer_side"],
                "visual_identifier": row["visual_identifier"],
                "tournament_event": row["tournament_event"],
                "final_score": row["final_score"],
                "bout_date": row["bout_date"],
                "clip_filenames": json.loads(row["clip_filenames_json"] or "[]"),
                "video_gcs_paths": video_gcs_paths,
                "video_clip_count": len(video_gcs_paths),
                "bout_summary": row["bout_summary"],
                "what_worked": json.loads(row["what_worked_json"] or "[]"),
                "tactical_mistakes": json.loads(row["tactical_mistakes_json"] or "[]"),
                "execution_errors": json.loads(row["execution_errors_json"] or "[]"),
                "opponent_adjustments": json.loads(row["opponent_adjustments_json"] or "[]"),
                "key_turning_points": json.loads(row["key_turning_points_json"] or "[]"),
                "for_next_time": json.loads(row["for_next_time_json"] or "[]"),
                "touches": touches,
                "touch_count": len(touches),
                "touches_for": touches_for,
                "touches_against": touches_against,
                "verification_count": verification_count,
                "tactical_touch_errors": tactical_touch_errors,
                "execution_touch_errors": execution_touch_errors,
                "outcome": parse_bout_outcome(row["final_score"], touches_for, touches_against),
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
            }

    def update_bout_metadata(self, bout_id: str, updates: dict[str, Any]) -> Optional[dict[str, Any]]:
        existing = self.get_bout(bout_id)
        if not existing:
            return None

        set_clauses: list[str] = []
        params: list[Any] = []
        now = utcnow_iso()

        if "fencer_name" in updates and updates["fencer_name"]:
            set_clauses.append("fencer_name = ?")
            params.append(updates["fencer_name"].strip())

        if "opponent_name" in updates and updates["opponent_name"]:
            opp_hand = updates.get("opponent_handedness") or existing["opponent_handedness"] or "Right"
            opp = self.get_or_create_opponent(updates["opponent_name"].strip(), opp_hand)
            set_clauses.append("opponent_id = ?")
            params.append(opp["id"])
            set_clauses.append("opponent_name = ?")
            params.append(opp["name"])
            set_clauses.append("opponent_handedness = ?")
            params.append(opp["handedness"])
        elif "opponent_handedness" in updates and updates["opponent_handedness"]:
            set_clauses.append("opponent_handedness = ?")
            params.append(updates["opponent_handedness"])

        if "fencer_side" in updates and updates["fencer_side"]:
            set_clauses.append("fencer_side = ?")
            params.append(updates["fencer_side"])

        if "tournament_event" in updates and updates["tournament_event"]:
            set_clauses.append("tournament_event = ?")
            params.append(updates["tournament_event"].strip())

        if "final_score" in updates:
            raw_score = updates["final_score"]
            set_clauses.append("final_score = ?")
            params.append(raw_score.strip() if isinstance(raw_score, str) and raw_score.strip() else None)

        if "bout_date" in updates and updates["bout_date"]:
            set_clauses.append("bout_date = ?")
            params.append(updates["bout_date"].strip())

        if not set_clauses:
            return existing

        set_clauses.append("updated_at = ?")
        params.append(now)
        params.append(bout_id)

        with self._connect() as conn:
            conn.execute(
                f"UPDATE bouts SET {', '.join(set_clauses)} WHERE id = ?",
                params,
            )

        return self.get_bout(bout_id)

    def update_bout_summary_sections(
        self, bout_id: str, summary_data: dict[str, Any]
    ) -> Optional[dict[str, Any]]:
        if not self.get_bout(bout_id):
            return None
        now = utcnow_iso()
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE bouts
                SET bout_summary = ?,
                    for_next_time_json = ?,
                    what_worked_json = ?,
                    tactical_mistakes_json = ?,
                    execution_errors_json = ?,
                    opponent_adjustments_json = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    str(summary_data.get("bout_summary", "")),
                    json.dumps(list(summary_data.get("for_next_time") or [])),
                    json.dumps(list(summary_data.get("what_worked") or [])),
                    json.dumps(list(summary_data.get("tactical_mistakes") or [])),
                    json.dumps(list(summary_data.get("execution_errors") or [])),
                    json.dumps(list(summary_data.get("opponent_adjustments") or [])),
                    now,
                    bout_id,
                ),
            )
        return self.get_bout(bout_id)

    def update_touch(self, bout_id: str, touch_id: int, updates: dict[str, Any]) -> Optional[dict[str, Any]]:
        allowed_fields = {
            "period",
            "timestamp",
            "score_before",
            "opp_tendency",
            "result",
            "habit_tag",
            "error_type",
            "action_summary",
            "needs_verification",
            "strip_zone",
            "phase",
            "action_type",
            "target_line",
        }
        nullable_text_fields = {"score_before", "opp_tendency", "action_type", "target_line"}
        set_clauses: list[str] = []
        params: list[Any] = []
        now = utcnow_iso()
        for key, value in updates.items():
            if key not in allowed_fields:
                continue
            if value is None and key not in nullable_text_fields:
                continue
            if key == "needs_verification":
                set_clauses.append("needs_verification = ?")
                params.append(1 if bool(value) else 0)
            elif key in nullable_text_fields:
                raw = value.value if hasattr(value, "value") else value
                cleaned = raw.strip() if isinstance(raw, str) else ""
                set_clauses.append(f"{key} = ?")
                params.append(cleaned if cleaned else None)
            elif key == "timestamp" and isinstance(value, str):
                set_clauses.append("timestamp = ?")
                params.append(value.strip())
            else:
                set_clauses.append(f"{key} = ?")
                params.append(value.value if hasattr(value, "value") else value)

        if not set_clauses:
            with self._connect() as conn:
                row = conn.execute(
                    "SELECT * FROM touches WHERE id = ? AND bout_id = ?",
                    (touch_id, bout_id),
                ).fetchone()
                return self._row_to_touch(row) if row else None

        set_clauses.append("updated_at = ?")
        params.append(now)
        params.extend([touch_id, bout_id])

        with self._connect() as conn:
            cur = conn.execute(
                f"UPDATE touches SET {', '.join(set_clauses)} WHERE id = ? AND bout_id = ?",
                params,
            )
            if cur.rowcount == 0:
                return None
            if "result" in updates or "period" in updates:
                self._reconcile_touch_scores_conn(conn, bout_id, now)
            elif "score_before" in updates:
                self._reconcile_touch_scores_conn(conn, bout_id, now, anchor_touch_id=touch_id)
            conn.execute("UPDATE bouts SET updated_at = ? WHERE id = ?", (now, bout_id))
            row = conn.execute(
                "SELECT * FROM touches WHERE id = ? AND bout_id = ?",
                (touch_id, bout_id),
            ).fetchone()
            return self._row_to_touch(row)

    def _reconcile_touch_scores_conn(
        self,
        conn: sqlite3.Connection,
        bout_id: str,
        now: str,
        *,
        anchor_touch_id: Optional[int] = None,
    ) -> None:
        from backend.services.score_reconciler import recompute_touch_scores

        bout_row = conn.execute("SELECT final_score FROM bouts WHERE id = ?", (bout_id,)).fetchone()
        final_score = bout_row["final_score"] if bout_row else None
        rows = conn.execute(
            "SELECT id, touch_order, period, score_before, result FROM touches WHERE bout_id = ? ORDER BY touch_order ASC, id ASC",
            (bout_id,),
        ).fetchall()
        if not rows:
            return
        touch_dicts = [dict(r) for r in rows]
        recomputed = recompute_touch_scores(
            touch_dicts,
            final_score,
            anchor_touch_id=anchor_touch_id,
        )
        by_id = {int(r["id"]): r for r in touch_dicts}
        for tid, new_order, new_score_before in recomputed:
            old = by_id[tid]
            if int(old["touch_order"]) != new_order or (old["score_before"] or "") != new_score_before:
                conn.execute(
                    "UPDATE touches SET touch_order = ?, score_before = ?, updated_at = ? WHERE id = ? AND bout_id = ?",
                    (new_order, new_score_before, now, tid, bout_id),
                )

    def delete_bout(self, bout_id: str) -> bool:
        with self._connect() as conn:
            conn.execute("UPDATE analysis_jobs SET bout_id = NULL WHERE bout_id = ?", (bout_id,))
            cur = conn.execute("DELETE FROM bouts WHERE id = ?", (bout_id,))
            return cur.rowcount > 0

    def update_bout_video_paths(self, bout_id: str, video_gcs_paths: list[str]) -> None:
        now = utcnow_iso()
        with self._connect() as conn:
            conn.execute(
                "UPDATE bouts SET video_gcs_paths_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(video_gcs_paths), now, bout_id),
            )

    def _row_to_bout_summary(self, row: sqlite3.Row) -> dict[str, Any]:
        touches_for = row["touches_for"] or 0
        touches_against = row["touches_against"] or 0
        row_keys = row.keys()
        clip_filenames = json.loads(
            (row["clip_filenames_json"] if "clip_filenames_json" in row_keys else "[]") or "[]"
        )
        video_gcs_paths = json.loads(
            (row["video_gcs_paths_json"] if "video_gcs_paths_json" in row_keys else "[]") or "[]"
        )
        return {
            "id": row["id"],
            "job_id": row["job_id"],
            "fencer_name": row["fencer_name"],
            "opponent_id": row["opponent_id"],
            "opponent_name": row["opponent_name"],
            "opponent_handedness": row["opponent_handedness"],
            "fencer_side": row["fencer_side"],
            "visual_identifier": row["visual_identifier"],
            "tournament_event": row["tournament_event"],
            "final_score": row["final_score"],
            "bout_date": row["bout_date"],
            "clip_filenames": clip_filenames,
            "video_clip_count": len(video_gcs_paths),
            "bout_summary": row["bout_summary"],
            "touch_count": row["touch_count"] or 0,
            "touches_for": touches_for,
            "touches_against": touches_against,
            "verification_count": row["verification_count"] or 0,
            "tactical_touch_errors": row["tactical_touch_errors"] or 0,
            "execution_touch_errors": row["execution_touch_errors"] or 0,
            "outcome": parse_bout_outcome(row["final_score"], touches_for, touches_against),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def _row_to_touch(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "bout_id": row["bout_id"],
            "touch_order": row["touch_order"],
            "period": row["period"],
            "clip_index": row["clip_index"] if "clip_index" in row.keys() else None,
            "timestamp": row["timestamp"],
            "score_before": row["score_before"],
            "strip_zone": row["strip_zone"],
            "phase": row["phase"],
            "result": row["result"],
            "error_type": row["error_type"],
            "habit_tag": row["habit_tag"],
            "action_type": row["action_type"] if "action_type" in row.keys() else None,
            "target_line": row["target_line"] if "target_line" in row.keys() else None,
            "opp_tendency": row["opp_tendency"],
            "action_summary": row["action_summary"],
            "needs_verification": bool(row["needs_verification"]),
            "updated_at": row["updated_at"],
        }

    # --- Habit & Trend Dashboard ---

    @staticmethod
    def _extract_tournament_name(tournament_event: Optional[str]) -> str:
        raw = (tournament_event or "").strip()
        if not raw:
            return ""
        return raw.split("·")[0].strip()

    def get_dashboard_metrics(
        self,
        fencer_name: Optional[str] = None,
        timeframe: str = "all",
        opponent_handedness: Optional[str] = None,
        tournament: Optional[str] = None,
        bout_type: Optional[str] = None,
        bout_outcome: Optional[str] = None,
    ) -> dict[str, Any]:
        tf = (timeframe or "all").strip().lower()
        bt = (bout_type or "all").strip().lower()
        bo = (bout_outcome or "all").strip().lower()
        explicit_tournament = (tournament or "").strip()
        if explicit_tournament.lower() == "all":
            explicit_tournament = ""

        fencer_clauses: list[str] = []
        fencer_params: list[Any] = []
        if fencer_name and fencer_name.lower() != "all":
            fencer_clauses.append("LOWER(b.fencer_name) = LOWER(?)")
            fencer_params.append(fencer_name.strip())
        fencer_where = f"WHERE {' AND '.join(fencer_clauses)}" if fencer_clauses else ""

        with self._connect() as conn:
            tourn_rows = conn.execute(
                f"""
                SELECT b.tournament_event
                FROM bouts b
                {fencer_where}
                ORDER BY b.bout_date DESC, b.created_at DESC
                """,
                fencer_params,
            ).fetchall()

            available_tournaments: list[str] = []
            seen_tournaments: set[str] = set()
            for r in tourn_rows:
                t_name = self._extract_tournament_name(r["tournament_event"])
                if not t_name:
                    continue
                key = t_name.lower()
                if key not in seen_tournaments:
                    seen_tournaments.add(key)
                    available_tournaments.append(t_name)

            active_tournament: Optional[str] = None
            start_date: Optional[str] = None
            if explicit_tournament:
                active_tournament = explicit_tournament
            elif tf == "recent":
                active_tournament = available_tournaments[0] if available_tournaments else None
            else:
                start_date = compute_timeframe_start(tf)

            clauses: list[str] = list(fencer_clauses)
            params: list[Any] = list(fencer_params)
            if start_date:
                clauses.append("b.bout_date >= ?")
                params.append(start_date)
            if opponent_handedness and opponent_handedness.lower() in ("right", "left"):
                clauses.append("LOWER(b.opponent_handedness) = LOWER(?)")
                params.append(opponent_handedness.strip())
            if active_tournament:
                clauses.append(
                    "(LOWER(TRIM(b.tournament_event)) = LOWER(?) OR LOWER(TRIM(b.tournament_event)) LIKE LOWER(?))"
                )
                params.extend([active_tournament, f"{active_tournament} ·%"])
            elif tf == "recent" and not available_tournaments:
                clauses.append("1 = 0")

            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

            bout_rows = conn.execute(
                f"""
                SELECT b.id, b.bout_date, b.opponent_name, b.tournament_event, b.final_score
                FROM bouts b
                {where_sql}
                ORDER BY b.bout_date ASC, b.created_at ASC
                """,
                params,
            ).fetchall()

            all_touch_rows = conn.execute(
                f"""
                SELECT t.*, b.bout_date, b.opponent_name, b.tournament_event
                FROM touches t
                JOIN bouts b ON b.id = t.bout_id
                {where_sql}
                ORDER BY b.bout_date ASC, b.created_at ASC, t.touch_order ASC
                """,
                params,
            ).fetchall()

        if bt in ("pool", "de"):
            want_pool = bt == "pool"
            bout_rows = [
                r
                for r in bout_rows
                if bool(re.search(r"\bpools?\b", r["tournament_event"] or "", re.IGNORECASE))
                == want_pool
            ]
            all_touch_rows = [
                r
                for r in all_touch_rows
                if bool(re.search(r"\bpools?\b", r["tournament_event"] or "", re.IGNORECASE))
                == want_pool
            ]

        if bo in ("wins", "losses"):
            want_outcome = "W" if bo == "wins" else "L"
            touch_tallies: dict[str, list[int]] = {}
            for r in all_touch_rows:
                pair = touch_tallies.setdefault(r["bout_id"], [0, 0])
                if r["result"] == "touch_for":
                    pair[0] += 1
                elif r["result"] == "touch_against":
                    pair[1] += 1
            matching_bout_ids = {
                r["id"]
                for r in bout_rows
                if parse_bout_outcome(
                    r["final_score"],
                    touch_tallies.get(r["id"], [0, 0])[0],
                    touch_tallies.get(r["id"], [0, 0])[1],
                )
                == want_outcome
            }
            bout_rows = [r for r in bout_rows if r["id"] in matching_bout_ids]
            all_touch_rows = [r for r in all_touch_rows if r["bout_id"] in matching_bout_ids]

        total_bouts = len(bout_rows)
        needs_verification_count = sum(1 for r in all_touch_rows if r["needs_verification"])
        touch_rows = [r for r in all_touch_rows if not r["needs_verification"]]
        total_touches = len(touch_rows)
        touches_for = sum(1 for r in touch_rows if r["result"] == "touch_for")
        touches_against = sum(1 for r in touch_rows if r["result"] == "touch_against")

        # 1. Negative habit tags costing touches & positive scoring engines
        neg_counts: dict[str, int] = {}
        pos_counts: dict[str, int] = {}
        for r in touch_rows:
            tag = r["habit_tag"]
            if r["result"] == "touch_against" and tag in NEGATIVE_HABIT_TAGS:
                neg_counts[tag] = neg_counts.get(tag, 0) + 1
            elif r["result"] == "touch_against" and tag not in ("none", *POSITIVE_HABIT_TAGS):
                neg_counts[tag] = neg_counts.get(tag, 0) + 1
            if r["result"] == "touch_for" and tag in POSITIVE_HABIT_TAGS:
                pos_counts[tag] = pos_counts.get(tag, 0) + 1

        sorted_neg = sorted(neg_counts.items(), key=lambda x: (-x[1], x[0]))
        sorted_pos = sorted(pos_counts.items(), key=lambda x: (-x[1], x[0]))

        habit_errors = [
            {
                "habit_tag": tag,
                "count": count,
                "pct_of_touches_against": round((count / touches_against) * 100, 1) if touches_against else 0.0,
            }
            for tag, count in sorted_neg
        ]
        positive_habits = [
            {
                "habit_tag": tag,
                "count": count,
                "pct_of_touches_for": round((count / touches_for) * 100, 1) if touches_for else 0.0,
            }
            for tag, count in sorted_pos
        ]

        top_error_tags = [item["habit_tag"] for item in habit_errors[:5]]

        # 2. Strip zone win/loss breakdown (ordered left-to-right from own box to opponent box)
        strip_zones = self._build_strip_zone_stats(touch_rows)

        # 3. Per-bout time series for habit trends and tactical vs execution ratio
        bout_touch_buckets: dict[str, list[sqlite3.Row]] = {b["id"]: [] for b in bout_rows}
        for r in touch_rows:
            bout_touch_buckets.setdefault(r["bout_id"], []).append(r)

        tactical_total = 0
        execution_total = 0
        both_total = 0
        habit_by_date: dict[str, dict[str, Any]] = {}
        error_by_date: dict[str, dict[str, Any]] = {}

        for b in bout_rows:
            b_touches = bout_touch_buckets.get(b["id"], [])
            b_tactical = sum(1 for r in b_touches if r["error_type"] in ("tactical", "both"))
            b_execution = sum(1 for r in b_touches if r["error_type"] == "execution")
            b_both = 0
            tactical_total += b_tactical
            execution_total += b_execution
            both_total += b_both

            date_key = b["bout_date"]
            if date_key not in habit_by_date:
                habit_by_date[date_key] = {
                    "bout_id": date_key,
                    "bout_date": date_key,
                    "opponent_name": "",
                    "bouts_count": 0,
                    "counts": {tag: 0 for tag in top_error_tags},
                }
            date_bucket = habit_by_date[date_key]
            date_bucket["bouts_count"] += 1
            for r in b_touches:
                if r["result"] == "touch_against" and r["habit_tag"] in date_bucket["counts"]:
                    date_bucket["counts"][r["habit_tag"]] += 1

            if date_key not in error_by_date:
                error_by_date[date_key] = {
                    "bout_date": date_key,
                    "bouts_count": 0,
                    "tactical": 0,
                    "execution": 0,
                }
            err_bucket = error_by_date[date_key]
            err_bucket["bouts_count"] += 1
            err_bucket["tactical"] += b_tactical
            err_bucket["execution"] += b_execution

        error_ratio_series: list[dict[str, Any]] = []
        for d in sorted(error_by_date.values(), key=lambda x: x["bout_date"]):
            d_tac = d["tactical"]
            d_exe = d["execution"]
            d_sum = d_tac + d_exe
            error_ratio_series.append(
                {
                    "bout_id": d["bout_date"],
                    "bout_date": d["bout_date"],
                    "opponent_name": f"{d['bouts_count']} bout(s)",
                    "label": f"{d['bout_date']} ({d['bouts_count']} bout{'s' if d['bouts_count'] != 1 else ''})",
                    "tactical": d_tac,
                    "execution": d_exe,
                    "both": 0,
                    "tactical_pct": round((d_tac / d_sum) * 100, 1) if d_sum else 0.0,
                    "execution_pct": round((d_exe / d_sum) * 100, 1) if d_sum else 0.0,
                    "both_pct": 0.0,
                }
            )

        habit_trend_series: list[dict[str, Any]] = [
            {
                "bout_id": d["bout_id"],
                "bout_date": d["bout_date"],
                "opponent_name": f"{d['bouts_count']} bout(s)",
                "label": f"{d['bout_date']} ({d['bouts_count']} bout{'s' if d['bouts_count'] != 1 else ''})",
                "counts": d["counts"],
            }
            for d in sorted(habit_by_date.values(), key=lambda x: x["bout_date"])
        ]

        err_total = tactical_total + execution_total + both_total
        phase_stats = self._build_phase_stats(touch_rows)
        momentum_stats = self._build_momentum_stats(touch_rows)
        return {
            "fencer_name": fencer_name or "All",
            "timeframe": timeframe,
            "start_date": start_date,
            "available_tournaments": available_tournaments,
            "resolved_tournament": active_tournament,
            "summary": {
                "bouts_count": total_bouts,
                "total_touches": total_touches,
                "touches_for": touches_for,
                "touches_against": touches_against,
                "touch_win_pct": round((touches_for / total_touches) * 100, 1) if total_touches else 0.0,
                "needs_verification_count": needs_verification_count,
                "top_error_habit": habit_errors[0]["habit_tag"] if habit_errors else None,
                "top_positive_habit": positive_habits[0]["habit_tag"] if positive_habits else None,
            },
            "habit_errors": habit_errors,
            "positive_habits": positive_habits,
            "top_error_tags": top_error_tags,
            "habit_trend_series": habit_trend_series,
            "strip_zones": strip_zones,
            "phase_stats": phase_stats,
            "momentum_stats": momentum_stats,
            "error_type_totals": {
                "tactical": tactical_total,
                "execution": execution_total,
                "both": both_total,
                "total": err_total,
                "tactical_pct": round((tactical_total / err_total) * 100, 1) if err_total else 0.0,
                "execution_pct": round((execution_total / err_total) * 100, 1) if err_total else 0.0,
                "both_pct": round((both_total / err_total) * 100, 1) if err_total else 0.0,
            },
            "error_ratio_series": error_ratio_series,
        }

    # --- Opponent Dossiers ---

    def get_opponent_dossier_row(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> Optional[dict[str, Any]]:
        cleaned_fencer = (fencer_name or "").strip()
        with self._connect() as conn:
            if cleaned_fencer and cleaned_fencer.lower() != "all":
                row = conn.execute(
                    """
                    SELECT * FROM opponent_dossiers
                    WHERE opponent_id = ? AND LOWER(fencer_name) = LOWER(?)
                    """,
                    (opponent_id, cleaned_fencer),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    SELECT * FROM opponent_dossiers
                    WHERE opponent_id = ?
                    ORDER BY updated_at DESC
                    LIMIT 1
                    """,
                    (opponent_id,),
                ).fetchone()
            if not row:
                return None
            return {
                "opponent_id": row["opponent_id"],
                "fencer_name": row["fencer_name"],
                "opponent_style_profile": sanitize_dossier_text(row["opponent_style_profile"]),
                "evolution_and_adjustments": sanitize_dossier_text(row["evolution_and_adjustments"]),
                "what_has_worked": _sanitize_json_value(json.loads(row["what_has_worked_json"] or "[]")),
                "traps_to_avoid": _sanitize_json_value(json.loads(row["traps_to_avoid_json"] or "[]")),
                "rematch_game_plan": _sanitize_json_value(json.loads(row["rematch_game_plan_json"] or "[]")),
                "updated_at": row["updated_at"],
            }

    def upsert_opponent_dossier(
        self, opponent_id: int, dossier: OpponentDossierOutput, fencer_name: str = ""
    ) -> dict[str, Any]:
        now = utcnow_iso()
        cleaned_fencer = (fencer_name or "").strip()
        clean_profile = sanitize_dossier_text(dossier.opponent_style_profile)
        clean_evolution = sanitize_dossier_text(dossier.evolution_and_adjustments)
        clean_worked = _sanitize_json_value(dossier.what_has_worked)
        clean_traps = _sanitize_json_value(dossier.traps_to_avoid)
        clean_plan = _sanitize_json_value([cue.model_dump() for cue in dossier.rematch_game_plan])
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO opponent_dossiers (
                    opponent_id, fencer_name, opponent_style_profile, evolution_and_adjustments,
                    what_has_worked_json, traps_to_avoid_json, rematch_game_plan_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(opponent_id, fencer_name) DO UPDATE SET
                    opponent_style_profile = excluded.opponent_style_profile,
                    evolution_and_adjustments = excluded.evolution_and_adjustments,
                    what_has_worked_json = excluded.what_has_worked_json,
                    traps_to_avoid_json = excluded.traps_to_avoid_json,
                    rematch_game_plan_json = excluded.rematch_game_plan_json,
                    updated_at = excluded.updated_at
                """,
                (
                    opponent_id,
                    cleaned_fencer,
                    clean_profile,
                    clean_evolution,
                    json.dumps(clean_worked),
                    json.dumps(clean_traps),
                    json.dumps(clean_plan),
                    now,
                ),
            )
            conn.execute("UPDATE opponents SET updated_at = ? WHERE id = ?", (now, opponent_id))
        return self.get_opponent_dossier_row(opponent_id, fencer_name=cleaned_fencer)  # type: ignore[return-value]

    def delete_opponent_dossier(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> bool:
        cleaned_fencer = (fencer_name or "").strip()
        with self._connect() as conn:
            if cleaned_fencer and cleaned_fencer.lower() != "all":
                cur = conn.execute(
                    "DELETE FROM opponent_dossiers WHERE opponent_id = ? AND LOWER(fencer_name) = LOWER(?)",
                    (opponent_id, cleaned_fencer),
                )
            else:
                cur = conn.execute(
                    "DELETE FROM opponent_dossiers WHERE opponent_id = ?",
                    (opponent_id,),
                )
            return cur.rowcount > 0

    def list_bouts_for_opponent(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> list[dict[str, Any]]:
        cleaned_fencer = (fencer_name or "").strip()
        with self._connect() as conn:
            if cleaned_fencer and cleaned_fencer.lower() != "all":
                rows = conn.execute(
                    """
                    SELECT b.*,
                           COUNT(t.id) AS touch_count,
                           SUM(CASE WHEN t.result = 'touch_for' THEN 1 ELSE 0 END) AS touches_for,
                           SUM(CASE WHEN t.result = 'touch_against' THEN 1 ELSE 0 END) AS touches_against,
                           SUM(CASE WHEN t.needs_verification = 1 THEN 1 ELSE 0 END) AS verification_count,
                           SUM(CASE WHEN t.error_type IN ('tactical', 'both') THEN 1 ELSE 0 END) AS tactical_touch_errors,
                           SUM(CASE WHEN t.error_type IN ('execution', 'both') THEN 1 ELSE 0 END) AS execution_touch_errors
                    FROM bouts b
                    LEFT JOIN touches t ON t.bout_id = b.id
                    WHERE b.opponent_id = ? AND LOWER(b.fencer_name) = LOWER(?)
                    GROUP BY b.id
                    ORDER BY b.bout_date DESC, b.created_at DESC
                    """,
                    (opponent_id, cleaned_fencer),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT b.*,
                           COUNT(t.id) AS touch_count,
                           SUM(CASE WHEN t.result = 'touch_for' THEN 1 ELSE 0 END) AS touches_for,
                           SUM(CASE WHEN t.result = 'touch_against' THEN 1 ELSE 0 END) AS touches_against,
                           SUM(CASE WHEN t.needs_verification = 1 THEN 1 ELSE 0 END) AS verification_count,
                           SUM(CASE WHEN t.error_type IN ('tactical', 'both') THEN 1 ELSE 0 END) AS tactical_touch_errors,
                           SUM(CASE WHEN t.error_type IN ('execution', 'both') THEN 1 ELSE 0 END) AS execution_touch_errors
                    FROM bouts b
                    LEFT JOIN touches t ON t.bout_id = b.id
                    WHERE b.opponent_id = ?
                    GROUP BY b.id
                    ORDER BY b.bout_date DESC, b.created_at DESC
                    """,
                    (opponent_id,),
                ).fetchall()
            return [self._row_to_bout_summary(r) for r in rows]

    @staticmethod
    def _build_strip_zone_stats(touch_rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
        ordered_zones = [
            StripZone.OWN_WARNING_BOX.value,
            StripZone.OWN_HALF.value,
            StripZone.MIDDLE.value,
            StripZone.OPPONENT_HALF.value,
            StripZone.OPPONENT_WARNING_BOX.value,
        ]
        zone_map: dict[str, dict[str, int]] = {
            z: {"touches_for": 0, "touches_against": 0} for z in ordered_zones
        }
        for r in touch_rows:
            if r["result"] not in ("touch_for", "touch_against"):
                continue
            z = normalize_strip_zone(r["strip_zone"])
            if z not in zone_map:
                zone_map[z] = {"touches_for": 0, "touches_against": 0}
            if r["result"] == "touch_for":
                zone_map[z]["touches_for"] += 1
            else:
                zone_map[z]["touches_against"] += 1

        strip_zones = []
        for z in ordered_zones:
            tf_cnt = zone_map[z]["touches_for"]
            ta_cnt = zone_map[z]["touches_against"]
            total_z = tf_cnt + ta_cnt
            strip_zones.append(
                {
                    "strip_zone": z,
                    "touches_for": tf_cnt,
                    "touches_against": ta_cnt,
                    "total": total_z,
                    "win_pct": round((tf_cnt / total_z) * 100, 1) if total_z else 0.0,
                }
            )
        return strip_zones

    @staticmethod
    def _build_phase_stats(touch_rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
        ordered_phases = [
            BoutPhase.OFF_THE_LINE.value,
            BoutPhase.OWN_MARCH.value,
            BoutPhase.DEFENSE_VS_MARCH.value,
            BoutPhase.PULL_SHORT_TAKEOVER.value,
            BoutPhase.COUNTERATTACK_AIP.value,
            BoutPhase.CLOSE_QUARTERS.value,
        ]
        phase_map: dict[str, dict[str, int]] = {
            p: {"touches_for": 0, "touches_against": 0} for p in ordered_phases
        }
        for r in touch_rows:
            if r["result"] not in ("touch_for", "touch_against"):
                continue
            p = r["phase"]
            if p not in phase_map:
                phase_map[p] = {"touches_for": 0, "touches_against": 0}
            if r["result"] == "touch_for":
                phase_map[p]["touches_for"] += 1
            else:
                phase_map[p]["touches_against"] += 1

        phase_stats = []
        for p in ordered_phases:
            tf_cnt = phase_map[p]["touches_for"]
            ta_cnt = phase_map[p]["touches_against"]
            total_p = tf_cnt + ta_cnt
            phase_stats.append(
                {
                    "phase": p,
                    "touches_for": tf_cnt,
                    "touches_against": ta_cnt,
                    "total": total_p,
                    "win_pct": round((tf_cnt / total_p) * 100, 1) if total_p else 0.0,
                }
            )
        return phase_stats

    @staticmethod
    def _build_momentum_stats(touch_rows: list[sqlite3.Row]) -> dict[str, Any]:
        def _new_bucket() -> dict[str, int]:
            return {"touches_for": 0, "touches_against": 0}

        def _record(bucket: dict[str, int], result: str) -> None:
            if result == "touch_for":
                bucket["touches_for"] += 1
            elif result == "touch_against":
                bucket["touches_against"] += 1

        def _finalize(bucket: dict[str, int]) -> dict[str, Any]:
            tf = bucket["touches_for"]
            ta = bucket["touches_against"]
            total = tf + ta
            return {
                "touches_for": tf,
                "touches_against": ta,
                "total": total,
                "win_pct": round((tf / total) * 100, 1) if total else 0.0,
            }

        opening = _new_bucket()
        ahead = _new_bucket()
        tied = _new_bucket()
        trailing = _new_bucket()
        clutch = _new_bucket()
        bounce_1 = _new_bucket()
        bounce_2_plus = _new_bucket()
        de_periods: dict[int, dict[str, int]] = {
            1: _new_bucket(),
            2: _new_bucket(),
            3: _new_bucket(),
            4: _new_bucket(),
        }

        bouts_touches: dict[str, list[sqlite3.Row]] = {}
        for r in touch_rows:
            bouts_touches.setdefault(r["bout_id"], []).append(r)

        for bout_touches in bouts_touches.values():
            bout_touches_sorted = sorted(bout_touches, key=lambda x: x["touch_order"])
            event_str = bout_touches_sorted[0]["tournament_event"] if bout_touches_sorted else ""
            is_pool = bool(re.search(r"\bpools?\b", event_str or "", re.IGNORECASE))
            if is_pool:
                continue
            run_for = 0
            run_against = 0
            consec_against = 0

            for r in bout_touches_sorted:
                res = r["result"]
                period = int(r["period"] or 1)
                raw_sb = r["score_before"] or ""
                m = SCORE_PAIR_RE.search(raw_sb) if raw_sb else None
                if m:
                    s_for, s_against = int(m.group(1)), int(m.group(2))
                else:
                    s_for, s_against = run_for, run_against

                if s_for == 0 and s_against == 0:
                    _record(opening, res)
                if s_for > s_against:
                    _record(ahead, res)
                elif s_for < s_against:
                    _record(trailing, res)
                else:
                    _record(tied, res)

                if s_for >= 12 or s_against >= 12 or period >= 4:
                    _record(clutch, res)

                if consec_against >= 1:
                    _record(bounce_1, res)
                if consec_against >= 2:
                    _record(bounce_2_plus, res)

                p_key = 4 if period >= 4 else max(1, min(3, period))
                _record(de_periods[p_key], res)

                if res == "touch_for":
                    run_for = s_for + 1
                    run_against = s_against
                    consec_against = 0
                elif res == "touch_against":
                    run_for = s_for
                    run_against = s_against + 1
                    consec_against += 1

        period_labels = {1: "P1", 2: "P2", 3: "P3", 4: "PRIO"}
        de_period_list = []
        has_de_touches = any(
            (b["touches_for"] + b["touches_against"]) > 0 for b in de_periods.values()
        )
        if has_de_touches:
            for p_num in (1, 2, 3, 4):
                fin = _finalize(de_periods[p_num])
                if p_num == 4 and fin["total"] == 0:
                    continue
                de_period_list.append(
                    {
                        "period": p_num,
                        "label": period_labels[p_num],
                        **fin,
                    }
                )

        return {
            "opening_touch": _finalize(opening),
            "ahead": _finalize(ahead),
            "tied": _finalize(tied),
            "trailing": _finalize(trailing),
            "clutch": _finalize(clutch),
            "bounce_back_1": _finalize(bounce_1),
            "bounce_back_2_plus": _finalize(bounce_2_plus),
            "de_periods": de_period_list,
        }

    def get_opponent_scouting_card(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> Optional[dict[str, Any]]:
        cleaned_fencer = (fencer_name or "").strip()
        if cleaned_fencer.lower() == "all":
            cleaned_fencer = ""
        with self._connect() as conn:
            opp = conn.execute("SELECT * FROM opponents WHERE id = ?", (opponent_id,)).fetchone()
            if not opp:
                return None
            dossier_fencers_rows = conn.execute(
                """
                SELECT DISTINCT fencer_name FROM opponent_dossiers
                WHERE opponent_id = ? AND TRIM(fencer_name) != ''
                ORDER BY fencer_name ASC
                """,
                (opponent_id,),
            ).fetchall()
            available_fencers = [r["fencer_name"] for r in dossier_fencers_rows]
            target_fencer = cleaned_fencer
            if not target_fencer and len(available_fencers) == 1:
                target_fencer = available_fencers[0]

            h2h = self._compute_h2h_for_opponent(conn, opponent_id, fencer_name=target_fencer or None)
            if target_fencer:
                tendency_rows = conn.execute(
                    """
                    SELECT t.opp_tendency, COUNT(*) AS cnt
                    FROM touches t
                    JOIN bouts b ON b.id = t.bout_id
                    WHERE b.opponent_id = ? AND LOWER(b.fencer_name) = LOWER(?)
                      AND t.opp_tendency IS NOT NULL AND TRIM(t.opp_tendency) != ''
                    GROUP BY t.opp_tendency
                    ORDER BY cnt DESC, t.opp_tendency ASC
                    LIMIT 10
                    """,
                    (opponent_id, target_fencer),
                ).fetchall()
            else:
                tendency_rows = conn.execute(
                    """
                    SELECT t.opp_tendency, COUNT(*) AS cnt
                    FROM touches t
                    JOIN bouts b ON b.id = t.bout_id
                    WHERE b.opponent_id = ? AND t.opp_tendency IS NOT NULL AND TRIM(t.opp_tendency) != ''
                    GROUP BY t.opp_tendency
                    ORDER BY cnt DESC, t.opp_tendency ASC
                    LIMIT 10
                    """,
                    (opponent_id,),
                ).fetchall()
        dossier = self.get_opponent_dossier_row(opponent_id, fencer_name=target_fencer or None)
        if not target_fencer and dossier and dossier.get("fencer_name"):
            target_fencer = dossier["fencer_name"]
        bouts = self.list_bouts_for_opponent(opponent_id, fencer_name=target_fencer or None)
        with self._connect() as conn:
            if target_fencer:
                card_touch_rows = conn.execute(
                    """
                    SELECT t.bout_id, t.touch_order, t.period, t.score_before,
                           t.strip_zone, t.phase, t.result, b.tournament_event
                    FROM touches t
                    JOIN bouts b ON b.id = t.bout_id
                    WHERE b.opponent_id = ? AND LOWER(b.fencer_name) = LOWER(?)
                    ORDER BY b.bout_date ASC, b.created_at ASC, t.touch_order ASC
                    """,
                    (opponent_id, target_fencer),
                ).fetchall()
            else:
                card_touch_rows = conn.execute(
                    """
                    SELECT t.bout_id, t.touch_order, t.period, t.score_before,
                           t.strip_zone, t.phase, t.result, b.tournament_event
                    FROM touches t
                    JOIN bouts b ON b.id = t.bout_id
                    WHERE b.opponent_id = ?
                    ORDER BY b.bout_date ASC, b.created_at ASC, t.touch_order ASC
                    """,
                    (opponent_id,),
                ).fetchall()
        strip_zones = self._build_strip_zone_stats(card_touch_rows)
        phase_stats = self._build_phase_stats(card_touch_rows)
        momentum_stats = self._build_momentum_stats(card_touch_rows)
        return {
            "opponent": {
                "id": opp["id"],
                "name": opp["name"],
                "handedness": opp["handedness"],
                "fencer_name": target_fencer,
                "available_fencers": available_fencers,
                **h2h,
            },
            "dossier": dossier,
            "top_tendencies": [
                {"tag": r["opp_tendency"], "count": r["cnt"]} for r in tendency_rows
            ],
            "strip_zones": strip_zones,
            "phase_stats": phase_stats,
            "momentum_stats": momentum_stats,
            "bouts": bouts,
        }

    def record_gemini_usage(self, record: dict[str, Any]) -> None:
        now = utcnow_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO gemini_usage (
                    created_at, call_type, model, mode, fps, clips, label,
                    input_tokens, thought_tokens, tool_use_tokens,
                    output_tokens, total_tokens, estimated_cost_usd
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    now,
                    str(record.get("call_type") or "bout_analysis"),
                    str(record.get("model") or ""),
                    record.get("mode"),
                    record.get("fps"),
                    record.get("clips"),
                    str(record.get("label") or ""),
                    int(record.get("input_tokens") or 0),
                    int(record.get("thought_tokens") or 0),
                    int(record.get("tool_use_tokens") or 0),
                    int(record.get("output_tokens") or 0),
                    int(record.get("total_tokens") or 0),
                    float(record.get("estimated_cost_usd") or 0.0),
                ),
            )

    def get_usage_summary(self, limit: int = 50) -> dict[str, Any]:
        today_prefix = datetime.now(timezone.utc).date().isoformat()
        month_prefix = today_prefix[:7]

        def _agg(conn: sqlite3.Connection, where_sql: str = "", params: tuple[Any, ...] = ()) -> dict[str, Any]:
            row = conn.execute(
                f"""
                SELECT
                    COUNT(*) AS calls,
                    COALESCE(SUM(total_tokens), 0) AS total_tokens,
                    COALESCE(SUM(estimated_cost_usd), 0.0) AS estimated_cost_usd
                FROM gemini_usage
                {where_sql}
                """,
                params,
            ).fetchone()
            return {
                "calls": int(row["calls"]) if row else 0,
                "total_tokens": int(row["total_tokens"]) if row else 0,
                "estimated_cost_usd": round(float(row["estimated_cost_usd"]), 4) if row else 0.0,
            }

        with self._connect() as conn:
            today = _agg(conn, "WHERE created_at LIKE ?", (f"{today_prefix}%",))
            this_month = _agg(conn, "WHERE created_at LIKE ?", (f"{month_prefix}%",))
            all_time = _agg(conn)
            rows = conn.execute(
                """
                SELECT id, created_at, call_type, model, mode, fps, clips, label,
                       input_tokens, thought_tokens, tool_use_tokens,
                       output_tokens, total_tokens, estimated_cost_usd
                FROM gemini_usage
                ORDER BY created_at DESC, id DESC
                LIMIT ?
                """,
                (max(1, min(limit, 200)),),
            ).fetchall()

        return {
            "today": today,
            "this_month": this_month,
            "all_time": all_time,
            "recent_calls": [
                {
                    "id": r["id"],
                    "created_at": r["created_at"],
                    "call_type": r["call_type"],
                    "model": r["model"],
                    "mode": r["mode"],
                    "fps": r["fps"],
                    "clips": r["clips"],
                    "label": r["label"],
                    "input_tokens": r["input_tokens"],
                    "thought_tokens": r["thought_tokens"],
                    "tool_use_tokens": r["tool_use_tokens"],
                    "output_tokens": r["output_tokens"],
                    "total_tokens": r["total_tokens"],
                    "estimated_cost_usd": round(float(r["estimated_cost_usd"]), 4),
                }
                for r in rows
            ],
        }

    def get_app_settings(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
            return {str(r["key"]): str(r["value"]) for r in rows}

    def set_app_settings(self, updates: dict[str, Optional[str]]) -> dict[str, str]:
        now = utcnow_iso()
        with self._connect() as conn:
            for key, val in updates.items():
                cleaned_key = key.strip()
                if not cleaned_key:
                    continue
                if val is None or val == "":
                    conn.execute("DELETE FROM app_settings WHERE key = ?", (cleaned_key,))
                else:
                    conn.execute(
                        """
                        INSERT INTO app_settings (key, value, updated_at)
                        VALUES (?, ?, ?)
                        ON CONFLICT(key) DO UPDATE SET
                            value = excluded.value,
                            updated_at = excluded.updated_at
                        """,
                        (cleaned_key, str(val), now),
                    )
            rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
            return {str(r["key"]): str(r["value"]) for r in rows}
