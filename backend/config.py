from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional
from urllib.parse import unquote


def _load_dotenv_if_present(env_path: Path) -> None:
    """Minimal stdlib .env loader that never overwrites already-exported env vars."""
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[len("export "):].strip()
            if "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip()
            if (
                len(value) >= 2
                and ((value[0] == '"' and value[-1] == '"') or (value[0] == "'" and value[-1] == "'"))
            ):
                value = value[1:-1]
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        pass


def _resolve_sqlite_path(database_url: str, default_path: Path) -> Path:
    if not database_url:
        return default_path
    if database_url.startswith("sqlite:///"):
        raw = unquote(database_url[len("sqlite:///"):])
        return Path(raw)
    if database_url.startswith("sqlite://"):
        raw = unquote(database_url[len("sqlite://"):])
        return Path(raw)
    return Path(database_url)


def _load_or_create_session_secret(data_dir: Path, google_client_secret: str = "") -> str:
    env_secret = os.environ.get("SESSION_SECRET_KEY", "").strip()
    if env_secret:
        return env_secret
    if google_client_secret:
        import hashlib
        import hmac

        return hmac.new(
            b"kimfencing-session-secret-v1",
            google_client_secret.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
    data_dir.mkdir(parents=True, exist_ok=True)
    secret_file = data_dir / ".session_secret"
    if secret_file.is_file():
        existing = secret_file.read_text(encoding="utf-8").strip()
        if len(existing) >= 32:
            return existing
    generated = secrets.token_hex(32)
    try:
        secret_file.write_text(generated, encoding="utf-8")
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
    return generated


@dataclass
class Settings:
    google_client_id: str
    google_client_secret: str
    google_redirect_uri: str
    allowed_emails: set[str]
    gemini_api_key: str
    gemini_model: str
    gemini_video_fps: float
    database_url: str
    database_path: Path
    temp_storage_dir: Path
    session_secret_key: str
    gemini_video_mode: str = "static"
    default_fencers: list[str] = field(default_factory=list)
    session_ttl_seconds: int = 60 * 60 * 24 * 90  # 90 days
    oauth_state_ttl_seconds: int = 600
    cookie_secure_override: Optional[bool] = None
    gcs_bucket: str = ""
    gcs_db_object: str = "db/kimfencing.db"
    app_name: str = "Kim Fencing Video Analyzer"
    default_club: str = "Maximum Fencing Club"
    default_weapon: str = "Women's Foil"

    @classmethod
    def from_env(cls, base_dir: Optional[Path] = None) -> "Settings":
        root_dir = base_dir or Path(__file__).resolve().parent.parent
        _load_dotenv_if_present(root_dir / ".env")

        raw_allowed = os.environ.get("ALLOWED_EMAILS", "")
        allowed_emails = {
            email.strip().lower()
            for email in raw_allowed.split(",")
            if email.strip()
        }

        default_db = root_dir / "data" / "kimfencing.db"
        raw_db_url = os.environ.get("DATABASE_URL", "").strip()
        raw_db_path = os.environ.get("DATABASE_PATH", "").strip()
        if raw_db_path:
            db_path = Path(raw_db_path)
            db_url = raw_db_url or f"sqlite:///{db_path}"
        elif raw_db_url:
            db_url = raw_db_url
            db_path = _resolve_sqlite_path(raw_db_url, default_db)
        else:
            db_path = default_db
            db_url = f"sqlite:///{default_db}"

        if not db_path.is_absolute() and str(db_path) != ":memory:":
            db_path = (root_dir / db_path).resolve()

        data_dir = db_path.parent if str(db_path) != ":memory:" else (root_dir / "data")
        temp_storage_dir = Path(os.environ.get("TEMP_STORAGE_DIR", "/tmp/kimfencing_media"))
        google_client_secret = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
        session_secret = _load_or_create_session_secret(data_dir, google_client_secret)

        raw_fencers = os.environ.get("DEFAULT_FENCERS", "Rylie Kim,Natalie Kim")
        default_fencers = [f.strip() for f in raw_fencers.split(",") if f.strip()]

        raw_fps = os.environ.get("GEMINI_VIDEO_FPS", "2.0").strip()
        try:
            gemini_video_fps = max(0.5, float(raw_fps))
        except ValueError:
            gemini_video_fps = 2.0

        raw_mode = os.environ.get("GEMINI_VIDEO_MODE", "static").strip().lower()
        gemini_video_mode = raw_mode if raw_mode in {"static", "agentic", "auto"} else "static"

        gemini_model = os.environ.get("GEMINI_MODEL", "gemini-4-hydrogen").strip() or "gemini-4-hydrogen"

        cookie_secure_env = os.environ.get("COOKIE_SECURE", "").strip().lower()
        cookie_secure_override: Optional[bool] = None
        if cookie_secure_env in {"1", "true", "yes"}:
            cookie_secure_override = True
        elif cookie_secure_env in {"0", "false", "no"}:
            cookie_secure_override = False

        gcs_bucket = os.environ.get("GCS_BUCKET", "").strip()
        gcs_db_object = os.environ.get("GCS_DB_OBJECT", "db/kimfencing.db").strip() or "db/kimfencing.db"
        app_name = os.environ.get("APP_NAME", "Kim Fencing Video Analyzer").strip() or "Kim Fencing Video Analyzer"
        default_club = os.environ.get("DEFAULT_CLUB", "Maximum Fencing Club").strip() or "Maximum Fencing Club"
        raw_weapon = os.environ.get("DEFAULT_WEAPON", "Women's Foil").strip()
        default_weapon = raw_weapon if raw_weapon in {"Women's Foil", "Men's Foil"} else "Women's Foil"

        return cls(
            google_client_id=os.environ.get("GOOGLE_CLIENT_ID", "").strip(),
            google_client_secret=os.environ.get("GOOGLE_CLIENT_SECRET", "").strip(),
            google_redirect_uri=os.environ.get("GOOGLE_REDIRECT_URI", "").strip(),
            allowed_emails=allowed_emails,
            gemini_api_key=os.environ.get("GEMINI_API_KEY", "").strip(),
            gemini_model=gemini_model,
            gemini_video_fps=gemini_video_fps,
            gemini_video_mode=gemini_video_mode,
            database_url=db_url,
            database_path=db_path,
            temp_storage_dir=temp_storage_dir,
            session_secret_key=session_secret,
            default_fencers=default_fencers,
            cookie_secure_override=cookie_secure_override,
            gcs_bucket=gcs_bucket,
            gcs_db_object=gcs_db_object,
            app_name=app_name,
            default_club=default_club,
            default_weapon=default_weapon,
        )
