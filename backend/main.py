from __future__ import annotations

import asyncio
import logging
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from backend.auth import (
    ensure_fresh_access_token,
    get_repo,
    get_settings,
    require_family_user,
    router as auth_router,
)
from backend.config import Settings
from backend.db.repository import FencingRepositoryProtocol, SQLiteFencingRepository, utcnow_iso
from backend.schemas import (
    AnalysisSettingsPatchInput,
    BoutMetadataInput,
    BoutMetadataPatchInput,
    FencerCreateInput,
    FencerPatchInput,
    OpponentCreateInput,
    TouchPatchInput,
)
from backend.services.email_service import (
    render_bout_report_email,
    render_scouting_report_email,
    send_gmail_html,
)
from backend.services.gemini_service import GeminiFencingService
from backend.services.google_docs_service import (
    GoogleDocsError,
    compute_notes_hash,
    extract_incremental_doc_changes,
    extract_text_from_docx_bytes,
    fetch_google_doc_text,
)
from backend.services.http_client import HttpTransportProtocol, Urllib3HttpTransport
from backend.services.photos_picker import PhotosPickerClient, sanitize_filename
from backend.services.pipeline import TwoStagePipeline

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIST_DIR = ROOT_DIR / "frontend" / "dist"
OFFLINE_STATIC_DIR = Path(__file__).resolve().parent / "static"


def _resolve_static_dir() -> Path:
    if (FRONTEND_DIST_DIR / "index.html").is_file():
        return FRONTEND_DIST_DIR
    return OFFLINE_STATIC_DIR


def get_pipeline(request: Request) -> TwoStagePipeline:
    return request.app.state.pipeline


def get_picker_client(request: Request) -> PhotosPickerClient:
    return request.app.state.picker_client


def create_app(
    *,
    settings: Optional[Settings] = None,
    repo: Optional[FencingRepositoryProtocol] = None,
    http_client: Optional[HttpTransportProtocol] = None,
    gemini_client: Optional[Any] = None,
) -> FastAPI:
    app_settings = settings or Settings.from_env(ROOT_DIR)
    app_repo: FencingRepositoryProtocol = repo or SQLiteFencingRepository(app_settings.database_path)
    app_http: HttpTransportProtocol = http_client or Urllib3HttpTransport()
    picker_client = PhotosPickerClient(app_http)
    gemini_service = GeminiFencingService(
        app_settings,
        client=gemini_client,
        on_usage=app_repo.record_gemini_usage,
    )
    gcs_sync = None
    if app_settings.gcs_bucket and isinstance(app_repo, SQLiteFencingRepository):
        from backend.db.gcs_sync import GcsSqliteSync

        gcs_sync = GcsSqliteSync(
            db_path=app_settings.database_path,
            bucket_name=app_settings.gcs_bucket,
            object_name=app_settings.gcs_db_object,
        )

    pipeline = TwoStagePipeline(
        settings=app_settings,
        repo=app_repo,
        picker_client=picker_client,
        gemini_service=gemini_service,
        gcs_sync=gcs_sync,
    )

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI) -> AsyncIterator[None]:
        def _init_sqlite() -> None:
            if isinstance(app_repo, SQLiteFencingRepository):
                app_repo.init_db(
                    default_fencers=app_settings.default_fencers,
                    default_club=app_settings.default_club,
                    default_weapon=app_settings.default_weapon,
                )
            else:
                app_repo.init_db()

        if gcs_sync is not None and isinstance(app_repo, SQLiteFencingRepository):
            gcs_sync.download_if_exists()
            app_repo.set_on_write(gcs_sync.schedule_upload)
            gcs_sync.run_without_upload(_init_sqlite)
            gcs_sync.upload_snapshot()
        else:
            _init_sqlite()
        saved_settings = app_repo.get_app_settings()
        if saved_settings.get("gemini_video_fps"):
            try:
                app_settings.gemini_video_fps = max(0.5, min(4.0, float(saved_settings["gemini_video_fps"])))
            except ValueError:
                pass
        if saved_settings.get("gemini_model") in {"gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"}:
            app_settings.gemini_model = saved_settings["gemini_model"]
        pipeline.start()
        try:
            yield
        finally:
            await pipeline.stop()
            if gcs_sync is not None:
                gcs_sync.flush(force=True)

    app = FastAPI(
        title=app_settings.app_name,
        version="1.0.0",
        lifespan=lifespan,
    )
    app.add_middleware(GZipMiddleware, minimum_size=500)
    app.state.settings = app_settings
    app.state.repo = app_repo
    app.state.gcs_sync = gcs_sync
    app.state.http_client = app_http
    app.state.picker_client = picker_client
    app.state.gemini_service = gemini_service
    app.state.pipeline = pipeline
    app.state.picker_locks: dict[str, asyncio.Lock] = {}

    app.include_router(auth_router)

    # --- Public Config & Health ---

    @app.get("/api/config")
    async def public_config() -> dict[str, Any]:
        return {
            "app_name": app_settings.app_name,
            "default_club": app_settings.default_club,
            "default_weapon": app_settings.default_weapon,
        }

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "model": app_settings.gemini_model,
            "persistence": "gcs" if gcs_sync is not None else "local_sqlite",
            "stage2_queue_depth": pipeline.stage2_queue.qsize(),
        }

    # --- Fencers ---

    @app.get("/api/fencers")
    async def list_fencers(
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        return {"fencers": current_repo.list_fencers()}

    @app.post("/api/fencers", status_code=201)
    async def create_fencer(
        payload: FencerCreateInput,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
    ) -> dict[str, Any]:
        fencer = current_repo.create_fencer(
            name=payload.name,
            handedness=payload.handedness,
            weapon=payload.weapon or current_settings.default_weapon,
            club=payload.club.strip() or current_settings.default_club,
            age_categories=payload.age_categories.strip() or payload.weapon or current_settings.default_weapon,
            focus_areas=payload.focus_areas,
            development_profile=payload.development_profile,
            notes_doc_url=payload.notes_doc_url,
        )
        return {"fencer": fencer}

    @app.patch("/api/fencers/{fencer_id}")
    async def patch_fencer(
        fencer_id: int,
        payload: FencerPatchInput,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        updates = payload.model_dump(exclude_none=True)
        updated = current_repo.update_fencer(fencer_id, updates)
        if not updated:
            raise HTTPException(status_code=404, detail="Fencer not found.")
        return {"fencer": updated}

    @app.delete("/api/fencers/{fencer_id}")
    async def delete_fencer(
        fencer_id: int,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        ok, err = current_repo.delete_fencer(fencer_id)
        if not ok:
            status = 404 if err == "Fencer not found." else 400
            raise HTTPException(status_code=status, detail=err)
        return {"deleted": True, "fencer_id": fencer_id}

    @app.get("/api/fencers/{fencer_id}/notes")
    async def list_fencer_notes(
        fencer_id: int,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        fencer = current_repo.get_fencer_by_id(fencer_id)
        if not fencer:
            raise HTTPException(status_code=404, detail="Fencer not found.")
        return {"notes": current_repo.list_fencer_notes(fencer_id)}

    @app.delete("/api/fencers/{fencer_id}/notes/{note_id}")
    async def delete_fencer_note(
        fencer_id: int,
        note_id: int,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        deleted = current_repo.delete_fencer_note(fencer_id, note_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Note not found.")
        return {"deleted": True, "note_id": note_id}

    @app.post("/api/fencers/{fencer_id}/notes/ingest")
    async def ingest_fencer_notes(
        fencer_id: int,
        request: Request,
        files: list[UploadFile] = File(default=[]),
        notes_text: str = Form(default=""),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        fencer = current_repo.get_fencer_by_id(fencer_id)
        if not fencer:
            raise HTTPException(status_code=404, detail="Fencer not found.")
        if not files and not notes_text.strip():
            raise HTTPException(
                status_code=400,
                detail="Please attach at least one photo/document or enter notes text.",
            )
        if len(files) > 8:
            raise HTTPException(status_code=400, detail="Upload up to 8 files at a time.")

        max_bytes = 15 * 1024 * 1024
        image_ext_mime = {
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
            ".heic": "image/heic",
            ".heif": "image/heif",
        }
        attachments: list[dict[str, Any]] = []
        extracted_text_chunks: list[str] = []
        if notes_text.strip():
            extracted_text_chunks.append(notes_text.strip())
        labels: list[str] = []
        has_photo = False
        has_doc = False

        for upload in files:
            filename = sanitize_filename(upload.filename or "notes")
            ext = Path(filename).suffix.lower()
            raw = await upload.read()
            if not raw:
                continue
            if len(raw) > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=f"File '{filename}' exceeds the 15 MB limit.",
                )
            mime = (upload.content_type or "").split(";")[0].strip().lower()
            if mime.startswith("image/") or ext in image_ext_mime:
                resolved_mime = mime if mime.startswith("image/") else image_ext_mime[ext]
                attachments.append(
                    {"filename": filename, "mime_type": resolved_mime, "bytes": raw}
                )
                labels.append(filename)
                has_photo = True
            elif mime == "application/pdf" or ext == ".pdf":
                attachments.append(
                    {"filename": filename, "mime_type": "application/pdf", "bytes": raw}
                )
                labels.append(filename)
                has_doc = True
            elif ext == ".docx" or mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
                try:
                    doc_text = extract_text_from_docx_bytes(raw)
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail=str(exc)) from exc
                if doc_text:
                    extracted_text_chunks.append(f"--- {filename} ---\n{doc_text}")
                labels.append(filename)
                has_doc = True
            elif mime.startswith("text/") or ext in {".txt", ".md", ".markdown", ".csv"}:
                decoded = raw.decode("utf-8", errors="replace").strip()
                if decoded:
                    extracted_text_chunks.append(f"--- {filename} ---\n{decoded}")
                labels.append(filename)
                has_doc = True
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unsupported file type for '{filename}'. Upload photos (JPG, PNG, WEBP, HEIC), PDFs, DOCX, or TXT/MD files.",
                )

        if not attachments and not extracted_text_chunks:
            raise HTTPException(status_code=400, detail="Uploaded files contained no readable content.")

        source_type = "photo" if (has_photo and not has_doc) else ("document" if has_doc else "note")
        source_label = ", ".join(labels[:3]) + (f" (+{len(labels) - 3} more)" if len(labels) > 3 else "")
        if not source_label:
            source_label = "Manual note"

        recent_notes = current_repo.list_fencer_notes(fencer_id, limit=15)
        gemini_svc: GeminiFencingService = request.app.state.gemini_service
        try:
            synthesis = await asyncio.to_thread(
                gemini_svc.synthesize_fencer_notes,
                fencer=fencer,
                source_label=source_label,
                text_notes="\n\n".join(extracted_text_chunks),
                attachments=attachments,
                recent_notes=recent_notes,
            )
        except Exception as exc:
            logger.exception("Failed to synthesize fencer notes for fencer %s", fencer_id)
            raise HTTPException(status_code=502, detail=f"Could not process notes: {exc}") from exc

        created_note = current_repo.add_fencer_note(
            fencer_id,
            source_type=source_type,
            source_label=source_label,
            extracted_notes=synthesis.extracted_notes,
        )
        updated_fencer = current_repo.update_fencer(
            fencer_id,
            {
                "development_profile": synthesis.updated_development_profile,
                "focus_areas": synthesis.updated_focus_areas,
            },
        )
        return {
            "fencer": updated_fencer,
            "note": created_note,
            "change_summary": synthesis.change_summary,
        }

    @app.post("/api/fencers/{fencer_id}/notes/sync-doc")
    async def sync_fencer_google_doc(
        fencer_id: int,
        request: Request,
        user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
    ) -> Any:
        fencer = current_repo.get_fencer_by_id(fencer_id)
        if not fencer:
            raise HTTPException(status_code=404, detail="Fencer not found.")

        doc_url = (fencer.get("notes_doc_url") or "").strip()
        force = False
        try:
            body = await request.json()
            if isinstance(body, dict):
                if body.get("doc_url") is not None:
                    doc_url = str(body["doc_url"]).strip()
                    current_repo.update_fencer(fencer_id, {"notes_doc_url": doc_url})
                force = bool(body.get("force", False))
        except Exception:
            pass

        if not doc_url:
            raise HTTPException(
                status_code=400,
                detail="No Google Doc link is configured for this fencer yet.",
            )

        access_token = await ensure_fresh_access_token(
            repo=current_repo,
            user_session=user,
            settings=current_settings,
            http_client=request.app.state.http_client,
        )
        try:
            doc_title, plain_text = await fetch_google_doc_text(
                access_token=access_token,
                doc_url_or_id=doc_url,
                http_client=request.app.state.http_client,
            )
        except GoogleDocsError as exc:
            return JSONResponse(
                {"detail": str(exc), "reauth_required": exc.reauth_required},
                status_code=exc.status_code,
            )

        now = utcnow_iso()
        if not plain_text.strip():
            updated = current_repo.update_fencer(fencer_id, {"notes_doc_synced_at": now})
            return {
                "fencer": updated,
                "synced": False,
                "status": "empty",
                "message": f"'{doc_title}' is currently empty — add notes there and sync again.",
            }

        doc_hash = compute_notes_hash(plain_text)
        if not force and doc_hash == (fencer.get("notes_doc_last_hash") or ""):
            updated = current_repo.update_fencer(fencer_id, {"notes_doc_synced_at": now})
            return {
                "fencer": updated,
                "synced": False,
                "status": "up_to_date",
                "message": f"Already up to date with '{doc_title}'.",
            }

        previous_text = (fencer.get("notes_doc_last_text") or "").strip()
        is_incremental = bool(previous_text and not force)
        if is_incremental:
            incremental_text = extract_incremental_doc_changes(previous_text, plain_text)
            if not incremental_text:
                updated = current_repo.update_fencer(
                    fencer_id,
                    {
                        "notes_doc_synced_at": now,
                        "notes_doc_last_hash": doc_hash,
                        "notes_doc_last_text": plain_text,
                    },
                )
                return {
                    "fencer": updated,
                    "synced": False,
                    "status": "up_to_date",
                    "message": f"No new additions found in '{doc_title}'.",
                }
            notes_for_gemini = (
                f"INCREMENTAL UPDATES ADDED TO '{doc_title}' SINCE LAST SYNC "
                f"(incorporate ONLY these new/edited points into the existing master profile without duplicating earlier points):\n\n"
                f"{incremental_text}"
            )
        else:
            notes_for_gemini = plain_text

        recent_notes = current_repo.list_fencer_notes(fencer_id, limit=15)
        gemini_svc: GeminiFencingService = request.app.state.gemini_service
        try:
            synthesis = await asyncio.to_thread(
                gemini_svc.synthesize_fencer_notes,
                fencer=fencer,
                source_label=f"Google Doc: {doc_title}",
                text_notes=notes_for_gemini,
                attachments=[],
                recent_notes=recent_notes,
            )
        except Exception as exc:
            logger.exception("Failed to synthesize Google Doc notes for fencer %s", fencer_id)
            raise HTTPException(status_code=502, detail=f"Could not synthesize Google Doc notes: {exc}") from exc

        created_note = current_repo.upsert_fencer_google_doc_note(
            fencer_id,
            source_label=doc_title,
            extracted_notes=synthesis.extracted_notes,
            append_incremental=is_incremental,
        )
        updated_fencer = current_repo.update_fencer(
            fencer_id,
            {
                "development_profile": synthesis.updated_development_profile,
                "focus_areas": synthesis.updated_focus_areas,
                "notes_doc_synced_at": now,
                "notes_doc_last_hash": doc_hash,
                "notes_doc_last_text": plain_text,
            },
        )
        return {
            "fencer": updated_fencer,
            "note": created_note,
            "synced": True,
            "status": "updated",
            "change_summary": synthesis.change_summary,
        }

    # --- Google Photos Picker Workflow ---

    @app.post("/api/picker/sessions")
    async def create_picker_session(
        metadata: BoutMetadataInput,
        request: Request,
        user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
        current_picker: PhotosPickerClient = Depends(get_picker_client),
    ) -> dict[str, Any]:
        access_token = await ensure_fresh_access_token(
            repo=current_repo,
            user_session=user,
            settings=current_settings,
            http_client=request.app.state.http_client,
        )
        try:
            session_info = await current_picker.create_session(access_token)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        current_repo.create_picker_session(
            session_id=session_info["session_id"],
            user_session_id=user["id"],
            user_email=user["email"],
            picker_uri=session_info["picker_uri"],
            poll_interval_ms=session_info["poll_interval_ms"],
            timeout_in_sec=session_info["timeout_in_sec"],
            metadata=metadata.model_dump(),
        )
        return {
            "sessionId": session_info["session_id"],
            "pickerUri": session_info["picker_uri"],
            "autocloseUri": session_info["autoclose_uri"],
            "pollIntervalMs": session_info["poll_interval_ms"],
            "timeoutInSec": session_info["timeout_in_sec"],
        }

    @app.get("/api/picker/sessions/{session_id}")
    async def poll_picker_session(
        session_id: str,
        request: Request,
        user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
        current_picker: PhotosPickerClient = Depends(get_picker_client),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        locks: dict[str, asyncio.Lock] = request.app.state.picker_locks
        lock = locks.setdefault(session_id, asyncio.Lock())
        async with lock:
            stored = current_repo.get_picker_session(session_id)
            if not stored:
                raise HTTPException(status_code=404, detail="Picker session not found.")
            if stored["user_email"].lower() != user["email"].lower():
                raise HTTPException(status_code=403, detail="Picker session belongs to another user.")

            if stored.get("job_id"):
                return {
                    "sessionId": session_id,
                    "mediaItemsSet": True,
                    "jobId": stored["job_id"],
                    "pollIntervalMs": stored["poll_interval_ms"],
                }

            access_token = await ensure_fresh_access_token(
                repo=current_repo,
                user_session=user,
                settings=current_settings,
                http_client=request.app.state.http_client,
            )
            try:
                remote = await current_picker.get_session(access_token, session_id)
            except Exception as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc

            if not remote["media_items_set"]:
                return {
                    "sessionId": session_id,
                    "mediaItemsSet": False,
                    "jobId": None,
                    "pollIntervalMs": remote["poll_interval_ms"],
                    "timeoutInSec": remote["timeout_in_sec"],
                }

            try:
                video_items = await current_picker.list_video_items(access_token, session_id)
            except Exception as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc

            if not video_items:
                try:
                    await current_picker.delete_session(access_token, session_id)
                except Exception:
                    pass
                raise HTTPException(
                    status_code=400,
                    detail="No video clips were selected in Google Photos. Please select at least one bout video.",
                )

            job = current_repo.create_job(
                user_email=user["email"],
                metadata=stored["metadata"],
                status="downloading",
                status_detail=f"Downloading {len(video_items)} clip(s) from Google Photos...",
                clip_count=len(video_items),
                picker_session_id=session_id,
            )
            current_repo.mark_picker_session_queued(session_id, job["id"])
            current_pipeline.launch_stage1_picker_download(
                job_id=job["id"],
                session_id=session_id,
                access_token=access_token,
                video_items=video_items,
            )
            return {
                "sessionId": session_id,
                "mediaItemsSet": True,
                "jobId": job["id"],
                "clipCount": len(video_items),
            }

    # --- Direct Local Video Upload + Jobs Queue ---

    @app.post("/api/jobs/upload")
    async def upload_local_videos(
        fencer_name: str = Form(...),
        opponent_name: str = Form(...),
        opponent_handedness: str = Form("Right"),
        fencer_side: str = Form("Left"),
        visual_identifier: Optional[str] = Form(None),
        tournament_event: str = Form(...),
        final_score: Optional[str] = Form(None),
        score_progression: Optional[str] = Form(None),
        bout_notes: Optional[str] = Form(None),
        bout_date: Optional[str] = Form(None),
        files: list[UploadFile] = File(...),
        user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        if not files:
            raise HTTPException(status_code=400, detail="Please attach at least one video clip.")
        metadata = BoutMetadataInput(
            fencer_name=fencer_name,
            opponent_name=opponent_name,
            opponent_handedness="Left" if opponent_handedness == "Left" else "Right",
            fencer_side=fencer_side if fencer_side in ("Auto", "Left", "Right") else "Auto",
            visual_identifier=visual_identifier,
            tournament_event=tournament_event,
            final_score=final_score,
            score_progression=score_progression,
            bout_notes=bout_notes,
            bout_date=bout_date,
        )
        job = current_repo.create_job(
            user_email=user["email"],
            metadata=metadata.model_dump(),
            status="downloaded",
            status_detail="Downloaded (Queued for Analysis)",
            clip_count=len(files),
        )
        raw_dir = current_settings.temp_storage_dir / job["id"] / "raw"
        raw_dir.mkdir(parents=True, exist_ok=True)
        saved_paths: list[str] = []
        try:
            for idx, upload in enumerate(files, start=1):
                safe_name = sanitize_filename(upload.filename or f"period_{idx}.mp4", f"period_{idx}.mp4")
                dest = raw_dir / f"{idx:02d}_{safe_name}"
                with dest.open("wb") as out_fh:
                    while True:
                        chunk = await upload.read(524288)
                        if not chunk:
                            break
                        out_fh.write(chunk)
                if current_pipeline.gcs_sync is not None:
                    gcs_uri = await asyncio.to_thread(
                        current_pipeline.gcs_sync.upload_clip, job["id"], dest
                    )
                    dest.unlink(missing_ok=True)
                    saved_paths.append(gcs_uri)
                else:
                    saved_paths.append(str(dest))
            if current_pipeline.gcs_sync is not None:
                shutil.rmtree(current_settings.temp_storage_dir / job["id"], ignore_errors=True)
        except Exception as exc:
            shutil.rmtree(current_settings.temp_storage_dir / job["id"], ignore_errors=True)
            if current_pipeline.gcs_sync is not None:
                current_pipeline.gcs_sync.delete_job_clips(job["id"])
            current_repo.update_job(
                job["id"],
                status="failed",
                status_detail="Upload failed",
                error_message=str(exc),
            )
            raise HTTPException(status_code=500, detail=f"Failed to save uploaded clips: {exc}") from exc

        updated_job = current_repo.update_job(
            job["id"],
            status="downloaded",
            status_detail="Downloaded (Queued for Analysis)",
            local_files=saved_paths,
        )
        current_pipeline.enqueue_stage2(job["id"])
        return {"jobId": job["id"], "job": updated_job}

    app.state.chunk_uploads = {}

    def _close_chunk_upload_session(session: dict[str, Any], *, cleanup_files: bool = False) -> None:
        for entry in session.get("files", []):
            writer = entry.get("writer")
            if writer is not None:
                try:
                    writer.close()
                except Exception:
                    pass
                entry["writer"] = None
        if cleanup_files:
            job_id = session.get("job_id")
            temp_dir = session.get("temp_dir")
            if temp_dir:
                shutil.rmtree(temp_dir, ignore_errors=True)
            gcs = session.get("gcs_sync")
            if gcs is not None and job_id:
                gcs.delete_job_clips(job_id)

    @app.post("/api/jobs/upload/init")
    async def init_chunked_upload(
        request: Request,
        user: dict[str, Any] = Depends(require_family_user),
        current_settings: Settings = Depends(get_settings),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        body = await request.json()
        raw_files = body.get("files") or []
        if not isinstance(raw_files, list) or len(raw_files) == 0:
            raise HTTPException(status_code=400, detail="Please select at least one video file.")
        metadata = BoutMetadataInput(
            fencer_name=body.get("fencer_name", ""),
            opponent_name=body.get("opponent_name", ""),
            opponent_handedness=body.get("opponent_handedness", "Right"),
            fencer_side=body.get("fencer_side", "Auto"),
            visual_identifier=body.get("visual_identifier"),
            tournament_event=body.get("tournament_event", ""),
            final_score=body.get("final_score"),
            score_progression=body.get("score_progression"),
            bout_notes=body.get("bout_notes"),
            bout_date=body.get("bout_date"),
        )
        job = current_repo.create_job(
            user_email=user["email"],
            metadata=metadata.model_dump(),
            status="downloading",
            status_detail="Uploading from device (0%)...",
            clip_count=len(raw_files),
        )
        raw_dir = current_settings.temp_storage_dir / job["id"] / "raw"
        file_entries: list[dict[str, Any]] = []
        total_bytes = 0
        for idx, item in enumerate(raw_files, start=1):
            orig_name = str((item or {}).get("name") or f"period_{idx}.mp4")
            size_bytes = max(0, int((item or {}).get("size") or 0))
            total_bytes += size_bytes
            safe_name = sanitize_filename(orig_name, f"period_{idx}.mp4")
            clip_name = f"{idx:02d}_{safe_name}"
            if current_pipeline.gcs_sync is not None:
                target_path, writer_factory = current_pipeline.gcs_sync.clip_uri_and_writer_factory(
                    job["id"], clip_name
                )
            else:
                raw_dir.mkdir(parents=True, exist_ok=True)
                dest = raw_dir / clip_name
                target_path = str(dest)
                writer_factory = lambda p=dest: p.open("wb")
            file_entries.append(
                {
                    "clip_name": clip_name,
                    "size": size_bytes,
                    "received": 0,
                    "target_path": target_path,
                    "writer_factory": writer_factory,
                    "writer": None,
                    "closed": False,
                }
            )

        app.state.chunk_uploads[job["id"]] = {
            "job_id": job["id"],
            "user_email": user["email"],
            "files": file_entries,
            "total_bytes": total_bytes,
            "received_bytes": 0,
            "temp_dir": current_settings.temp_storage_dir / job["id"],
            "gcs_sync": current_pipeline.gcs_sync,
        }
        return {"jobId": job["id"], "job": job}

    @app.post("/api/jobs/upload/{job_id}/chunk")
    async def upload_video_chunk(
        job_id: str,
        request: Request,
        file_index: int = Query(..., ge=0),
        is_last: bool = Query(default=False),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        session = app.state.chunk_uploads.get(job_id)
        if not session:
            raise HTTPException(status_code=404, detail="Upload session expired or not found. Please try uploading again.")
        files = session["files"]
        if file_index >= len(files):
            raise HTTPException(status_code=400, detail="Invalid file_index.")
        entry = files[file_index]
        chunk_bytes = await request.body()

        def _write_chunk() -> None:
            if entry["writer"] is None:
                entry["writer"] = entry["writer_factory"]()
            if chunk_bytes:
                entry["writer"].write(chunk_bytes)
            if is_last and entry["writer"] is not None:
                entry["writer"].close()
                entry["writer"] = None
                entry["closed"] = True

        try:
            await asyncio.to_thread(_write_chunk)
        except Exception as exc:
            _close_chunk_upload_session(session, cleanup_files=True)
            app.state.chunk_uploads.pop(job_id, None)
            current_repo.update_job(
                job_id,
                status="failed",
                status_detail="Upload failed",
                error_message=str(exc),
            )
            raise HTTPException(status_code=500, detail=f"Failed to write uploaded chunk: {exc}") from exc

        entry["received"] += len(chunk_bytes)
        session["received_bytes"] += len(chunk_bytes)
        total_bytes = session["total_bytes"]
        pct = min(99, int((session["received_bytes"] / total_bytes) * 100)) if total_bytes > 0 else 0
        session["status_detail"] = f"Uploading clip {file_index + 1} of {len(files)} ({pct}%)..."
        return {"ok": True, "received": entry["received"], "pct": pct}

    @app.post("/api/jobs/upload/{job_id}/complete")
    async def complete_chunked_upload(
        job_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        session = app.state.chunk_uploads.pop(job_id, None)
        if not session:
            raise HTTPException(status_code=404, detail="Upload session expired or not found.")
        try:
            await asyncio.to_thread(_close_chunk_upload_session, session, cleanup_files=False)
        except Exception as exc:
            _close_chunk_upload_session(session, cleanup_files=True)
            current_repo.update_job(
                job_id,
                status="failed",
                status_detail="Upload failed",
                error_message=str(exc),
            )
            raise HTTPException(status_code=500, detail=f"Failed to finalize upload: {exc}") from exc

        saved_paths = [entry["target_path"] for entry in session["files"]]
        updated_job = current_repo.update_job(
            job_id,
            status="downloaded",
            status_detail="Downloaded (Queued for Analysis)",
            local_files=saved_paths,
        )
        current_pipeline.enqueue_stage2(job_id)
        return {"jobId": job_id, "job": updated_job}

    @app.post("/api/jobs/upload/{job_id}/abort")
    async def abort_chunked_upload(
        job_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, bool]:
        session = app.state.chunk_uploads.pop(job_id, None)
        if session:
            await asyncio.to_thread(_close_chunk_upload_session, session, cleanup_files=True)
            current_repo.update_job(
                job_id,
                status="failed",
                status_detail="Upload cancelled",
                error_message="Upload was interrupted before finishing.",
            )
        return {"ok": True}

    @app.get("/api/jobs")
    async def list_jobs(
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        jobs = current_repo.list_jobs(limit=50)
        for job in jobs:
            session = app.state.chunk_uploads.get(job["id"])
            if session and session.get("status_detail") and job.get("status") == "downloading":
                job["status_detail"] = session["status_detail"]
            elif job.get("status") == "compressing":
                live_detail = current_pipeline.get_live_status_detail(job["id"])
                if live_detail:
                    job["status_detail"] = live_detail
        return {"jobs": jobs}

    @app.post("/api/jobs/{job_id}/retry")
    async def retry_job(
        job_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        job = current_repo.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found.")
        if job["status"] != "failed":
            raise HTTPException(status_code=400, detail="Only failed jobs can be retried.")
        has_saved_bout = bool(job.get("bout_id") and current_repo.get_bout(job["bout_id"]))
        local_files = job.get("local_files") or []
        has_local_files = current_pipeline.has_accessible_clips(local_files)
        if not has_saved_bout and not has_local_files:
            raise HTTPException(
                status_code=400,
                detail="Source clips are no longer on disk. Please re-select the videos from Google Photos.",
            )
        updated = current_repo.update_job(
            job_id,
            status="updating_dossier" if has_saved_bout else "downloaded",
            status_detail=(
                "Queued for Opponent Dossier update..."
                if has_saved_bout
                else "Downloaded (Queued for Analysis)"
            ),
            clear_error=True,
        )
        current_pipeline.enqueue_stage2(job_id)
        return {"job": updated}

    @app.post("/api/jobs/{job_id}/cancel")
    async def cancel_job(
        job_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        job = current_repo.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found.")
        if job["status"] in ("complete", "failed"):
            return {"job": job}
        current_pipeline.cancel_job(job_id, delete_files=False)
        updated = current_repo.update_job(
            job_id,
            status="failed",
            status_detail="Cancelled by user",
            error_message="Analysis cancelled.",
        )
        return {"job": updated}

    @app.delete("/api/jobs/{job_id}")
    async def delete_job(
        job_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
        current_settings: Settings = Depends(get_settings),
    ) -> dict[str, bool]:
        job = current_repo.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found.")
        current_pipeline.cancel_job(job_id, delete_files=True)
        shutil.rmtree(current_settings.temp_storage_dir / job_id, ignore_errors=True)
        current_repo.delete_job(job_id)
        return {"ok": True}

    # --- Bout Library & Inline Touch Editing ---

    @app.get("/api/bouts")
    async def list_bouts(
        fencer: Optional[str] = Query(default=None),
        opponent: Optional[str] = Query(default=None),
        date_from: Optional[str] = Query(default=None),
        date_to: Optional[str] = Query(default=None),
        needs_verification: bool = Query(default=False),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        bouts = current_repo.list_bouts(
            fencer_name=fencer,
            opponent_query=opponent,
            date_from=date_from,
            date_to=date_to,
            needs_verification_only=needs_verification,
        )
        return {"bouts": bouts}

    @app.get("/api/bouts/{bout_id}")
    async def get_bout(
        bout_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        bout = current_repo.get_bout(bout_id)
        if not bout:
            raise HTTPException(status_code=404, detail="Bout not found.")
        return {"bout": bout}

    @app.patch("/api/bouts/{bout_id}")
    async def patch_bout_metadata(
        bout_id: str,
        payload: BoutMetadataPatchInput,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        existing = current_repo.get_bout(bout_id)
        if not existing:
            raise HTTPException(status_code=404, detail="Bout not found.")
        old_fencer = existing["fencer_name"]
        old_opponent_id = existing["opponent_id"]

        updates = payload.model_dump(exclude_unset=True)
        updated = current_repo.update_bout_metadata(bout_id, updates)
        if not updated:
            raise HTTPException(status_code=404, detail="Bout not found.")

        fencer_changed = old_fencer.strip().lower() != updated["fencer_name"].strip().lower()
        opponent_changed = old_opponent_id != updated["opponent_id"]
        reports_refreshed = False

        if fencer_changed or opponent_changed:
            try:
                updated, _ = await current_pipeline.resynthesize_bout_and_dossier(
                    bout_id=bout_id,
                )
                await current_pipeline.reconcile_opponent_dossier_after_bout_delete(
                    old_opponent_id, fencer_name=old_fencer
                )
                reports_refreshed = True
            except Exception as exc:
                logger.warning(
                    "Bout %s metadata updated, but failed to refresh reports after fencer/opponent change: %s",
                    bout_id,
                    exc,
                )

        return {"bout": updated, "reports_refreshed": reports_refreshed}

    @app.patch("/api/bouts/{bout_id}/touches/{touch_id}")
    async def patch_touch(
        bout_id: str,
        touch_id: int,
        payload: TouchPatchInput,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        updates = payload.model_dump(exclude_unset=True)
        touch = current_repo.update_touch(bout_id, touch_id, updates)
        if not touch:
            raise HTTPException(status_code=404, detail="Touch not found for bout.")
        bout = current_repo.get_bout(bout_id)
        return {"touch": touch, "bout": bout}

    @app.post("/api/bouts/{bout_id}/resynthesize-dossier")
    async def resynthesize_bout_dossier(
        bout_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        if not current_repo.get_bout(bout_id):
            raise HTTPException(status_code=404, detail="Bout not found.")
        try:
            updated_bout, card = await current_pipeline.resynthesize_bout_and_dossier(
                bout_id=bout_id,
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Failed to update reports: {exc}") from exc
        return {"bout": updated_bout, "scouting_card": card}

    @app.delete("/api/bouts/{bout_id}")
    async def delete_bout(
        bout_id: str,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        bout = current_repo.get_bout(bout_id)
        if not bout:
            raise HTTPException(status_code=404, detail="Bout not found.")
        opponent_id = bout["opponent_id"]
        fencer_name = bout["fencer_name"]
        if not current_repo.delete_bout(bout_id):
            raise HTTPException(status_code=404, detail="Bout not found.")
        if gcs_sync is not None:
            await asyncio.to_thread(gcs_sync.delete_bout_videos, bout_id)
        dossier_action = "none"
        try:
            dossier_action = await current_pipeline.reconcile_opponent_dossier_after_bout_delete(
                opponent_id, fencer_name=fencer_name
            )
        except Exception as exc:
            logger.warning(
                "Bout %s deleted, but failed to reconcile scouting report for opponent %s: %s",
                bout_id,
                opponent_id,
                exc,
            )
        return {"ok": True, "dossier_action": dossier_action}

    @app.get("/api/bouts/{bout_id}/video/{clip_index}")
    async def stream_bout_video(
        bout_id: str,
        clip_index: int,
        request: Request,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> Response:
        if gcs_sync is None:
            raise HTTPException(status_code=404, detail="Video playback requires GCS storage.")
        bout = current_repo.get_bout(bout_id)
        if not bout:
            raise HTTPException(status_code=404, detail="Bout not found.")
        video_paths: list[str] = bout.get("video_gcs_paths") or []
        if clip_index < 1 or clip_index > len(video_paths):
            raise HTTPException(status_code=404, detail="Video clip not found for this bout.")
        object_name = video_paths[clip_index - 1]
        blob = await asyncio.to_thread(gcs_sync.get_video_blob, object_name)
        if blob is None or not blob.size:
            raise HTTPException(status_code=404, detail="Stored video clip is no longer available.")

        total_size = int(blob.size)
        range_header = request.headers.get("range", "").strip()
        chunk_cap = 2 * 1024 * 1024  # 2 MiB per range response for snappy mobile seeking

        if range_header.startswith("bytes="):
            spec = range_header[len("bytes="):].split(",", 1)[0].strip()
            start_str, _, end_str = spec.partition("-")
            try:
                if start_str:
                    start = int(start_str)
                    end = int(end_str) if end_str else min(start + chunk_cap - 1, total_size - 1)
                else:
                    suffix = int(end_str)
                    start = max(0, total_size - suffix)
                    end = total_size - 1
            except ValueError as exc:
                raise HTTPException(status_code=416, detail="Invalid Range header.") from exc
            if start < 0 or start >= total_size or end < start:
                raise HTTPException(
                    status_code=416,
                    detail="Requested range not satisfiable.",
                    headers={"Content-Range": f"bytes */{total_size}"},
                )
            end = min(end, start + chunk_cap - 1, total_size - 1)
            data = await asyncio.to_thread(blob.download_as_bytes, start=start, end=end)
            headers = {
                "Content-Range": f"bytes {start}-{end}/{total_size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(len(data)),
                "Cache-Control": "private, max-age=3600",
            }
            return Response(content=data, status_code=206, media_type="video/mp4", headers=headers)

        # No Range header: return initial 2 MiB chunk as 206 or full file if <= 2 MiB
        if total_size <= chunk_cap:
            data = await asyncio.to_thread(blob.download_as_bytes)
            return Response(
                content=data,
                status_code=200,
                media_type="video/mp4",
                headers={
                    "Accept-Ranges": "bytes",
                    "Content-Length": str(len(data)),
                    "Cache-Control": "private, max-age=3600",
                },
            )
        end = chunk_cap - 1
        data = await asyncio.to_thread(blob.download_as_bytes, start=0, end=end)
        return Response(
            content=data,
            status_code=206,
            media_type="video/mp4",
            headers={
                "Content-Range": f"bytes 0-{end}/{total_size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(len(data)),
                "Cache-Control": "private, max-age=3600",
            },
        )

    @app.post("/api/bouts/{bout_id}/email")
    async def email_bout_report(
        bout_id: str,
        request: Request,
        user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
    ) -> dict[str, Any]:
        bout = current_repo.get_bout(bout_id)
        if not bout:
            raise HTTPException(status_code=404, detail="Bout not found.")
        current_http: HttpTransportProtocol = request.app.state.http_client
        access_token = await ensure_fresh_access_token(
            repo=current_repo,
            user_session=user,
            settings=current_settings,
            http_client=current_http,
        )
        subject, plain_text, html_body = render_bout_report_email(
            bout, app_name=current_settings.app_name
        )
        try:
            await send_gmail_html(
                http_client=current_http,
                access_token=access_token,
                to_email=user["email"],
                subject=subject,
                plain_text=plain_text,
                html_body=html_body,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return {"ok": True, "sent_to": user["email"]}

    # --- Habit & Trend Dashboard ---

    @app.get("/api/dashboard")
    async def get_dashboard(
        fencer: Optional[str] = Query(default=None),
        timeframe: str = Query(default="all", pattern="^(recent|7d|30d|90d|season|all)$"),
        opponent_handedness: Optional[str] = Query(default=None),
        tournament: Optional[str] = Query(default=None),
        bout_type: Optional[str] = Query(default=None, pattern="^(all|pool|de)$"),
        bout_outcome: Optional[str] = Query(default=None, pattern="^(all|wins|losses)$"),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        metrics = current_repo.get_dashboard_metrics(
            fencer_name=fencer,
            timeframe=timeframe,
            opponent_handedness=opponent_handedness,
            tournament=tournament,
            bout_type=bout_type,
            bout_outcome=bout_outcome,
        )
        return metrics

    @app.get("/api/usage")
    async def get_usage(
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        return current_repo.get_usage_summary(limit=50)

    @app.get("/api/settings/analysis")
    async def get_analysis_settings(
        _user: dict[str, Any] = Depends(require_family_user),
        current_settings: Settings = Depends(get_settings),
    ) -> dict[str, Any]:
        return {
            "gemini_video_fps": current_settings.gemini_video_fps,
            "gemini_model": current_settings.gemini_model,
        }

    @app.patch("/api/settings/analysis")
    async def patch_analysis_settings(
        payload: AnalysisSettingsPatchInput,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
    ) -> dict[str, Any]:
        to_save: dict[str, Optional[str]] = {}
        if payload.gemini_video_fps is not None:
            current_settings.gemini_video_fps = payload.gemini_video_fps
            to_save["gemini_video_fps"] = str(payload.gemini_video_fps)
        if payload.gemini_model is not None:
            current_settings.gemini_model = payload.gemini_model
            to_save["gemini_model"] = payload.gemini_model
        if to_save:
            current_repo.set_app_settings(to_save)
        return {
            "gemini_video_fps": current_settings.gemini_video_fps,
            "gemini_model": current_settings.gemini_model,
        }

    # --- Opponent Scouting Dossiers ---

    @app.get("/api/opponents")
    async def list_opponents(
        q: str = Query(default=""),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        return {"opponents": current_repo.list_opponents(query=q)}

    @app.post("/api/opponents")
    async def create_opponent(
        payload: OpponentCreateInput,
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        opponent = current_repo.get_or_create_opponent(
            name=payload.name.strip(),
            handedness=payload.handedness,
        )
        return {"opponent": opponent}

    @app.get("/api/scouting-reports")
    async def list_scouting_reports(
        q: str = Query(default=""),
        fencer: Optional[str] = Query(default=None),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        return {
            "reports": current_repo.list_scouting_reports(query=q, fencer_name=fencer),
        }

    @app.get("/api/opponents/{opponent_id}")
    async def get_opponent_scouting_card(
        opponent_id: int,
        fencer: Optional[str] = Query(default=None),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, Any]:
        card = current_repo.get_opponent_scouting_card(opponent_id, fencer_name=fencer)
        if not card:
            raise HTTPException(status_code=404, detail="Opponent not found.")
        return card

    @app.post("/api/opponents/{opponent_id}/resynthesize")
    async def resynthesize_opponent(
        opponent_id: int,
        fencer: Optional[str] = Query(default=None),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_pipeline: TwoStagePipeline = Depends(get_pipeline),
    ) -> dict[str, Any]:
        cleaned_fencer = (fencer or "").strip() or None
        existing_card = current_repo.get_opponent_scouting_card(opponent_id, fencer_name=cleaned_fencer)
        if not existing_card:
            raise HTTPException(status_code=404, detail="Opponent not found.")
        if not existing_card.get("bouts"):
            current_repo.delete_opponent_dossier(opponent_id, fencer_name=cleaned_fencer)
            return {"scouting_card": None, "deleted": True}
        try:
            card = await current_pipeline.resynthesize_opponent_dossier(
                opponent_id=opponent_id,
                fencer_name=cleaned_fencer,
                ignore_existing_dossier=True,
            )
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Failed to re-synthesize opponent dossier: {exc}") from exc
        return {"scouting_card": card, "deleted": False}

    @app.delete("/api/opponents/{opponent_id}/dossier")
    async def delete_opponent_dossier(
        opponent_id: int,
        fencer: Optional[str] = Query(default=None),
        _user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
    ) -> dict[str, bool]:
        current_repo.delete_opponent_dossier(opponent_id, fencer_name=fencer)
        return {"ok": True}

    @app.post("/api/opponents/{opponent_id}/email")
    async def email_scouting_report(
        opponent_id: int,
        request: Request,
        fencer: Optional[str] = Query(default=None),
        user: dict[str, Any] = Depends(require_family_user),
        current_repo: FencingRepositoryProtocol = Depends(get_repo),
        current_settings: Settings = Depends(get_settings),
    ) -> dict[str, Any]:
        card = current_repo.get_opponent_scouting_card(opponent_id, fencer_name=fencer)
        if not card:
            raise HTTPException(status_code=404, detail="Opponent not found.")
        current_http: HttpTransportProtocol = request.app.state.http_client
        access_token = await ensure_fresh_access_token(
            repo=current_repo,
            user_session=user,
            settings=current_settings,
            http_client=current_http,
        )
        subject, plain_text, html_body = render_scouting_report_email(
            card, app_name=current_settings.app_name
        )
        try:
            await send_gmail_html(
                http_client=current_http,
                access_token=access_token,
                to_email=user["email"],
                subject=subject,
                plain_text=plain_text,
                html_body=html_body,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return {"ok": True, "sent_to": user["email"]}

    # --- Static Frontend Serving ---

    class ImmutableAssetStaticFiles(StaticFiles):
        async def get_response(self, path: str, scope: Any) -> Any:
            resp = await super().get_response(path, scope)
            if resp.status_code == 200:
                resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return resp

    static_dir = _resolve_static_dir()
    assets_dir = static_dir / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", ImmutableAssetStaticFiles(directory=str(assets_dir)), name="assets")

    def _serve_index(status_code: int = 200) -> HTMLResponse:
        resolved = _resolve_static_dir()
        index_path = resolved / "index.html"
        if not index_path.is_file():
            return HTMLResponse("<h1>Frontend build missing</h1>", status_code=status_code)
        return HTMLResponse(
            index_path.read_text(encoding="utf-8"),
            status_code=status_code,
            headers={"Cache-Control": "no-cache"},
        )

    @app.get("/forbidden", include_in_schema=False)
    async def forbidden_page() -> HTMLResponse:
        return _serve_index(status_code=403)

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str) -> Any:
        if full_path.startswith("api/"):
            return JSONResponse({"detail": "API endpoint not found."}, status_code=404)
        resolved = _resolve_static_dir()
        if full_path:
            candidate = (resolved / full_path).resolve()
            try:
                candidate.relative_to(resolved.resolve())
                if candidate.is_file():
                    if candidate.name == "sw.js":
                        return FileResponse(str(candidate), headers={"Cache-Control": "no-cache"})
                    return FileResponse(str(candidate))
            except ValueError:
                pass
        return _serve_index(status_code=200)

    return app


app = create_app()
