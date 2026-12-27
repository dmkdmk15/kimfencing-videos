from __future__ import annotations

import asyncio
import logging
import shutil
from pathlib import Path
from typing import Any, Optional

from backend.config import Settings
from backend.db.repository import FencingRepositoryProtocol
from backend.services.compressor import compress_video_clip
from backend.services.gemini_service import GeminiFencingService
from backend.services.photos_picker import PhotosPickerClient, sanitize_filename
from backend.services.score_reconciler import reconcile_bout_analysis

logger = logging.getLogger(__name__)


class TwoStagePipeline:
    """
    Decoupled Two-Stage Pipeline:
      - Stage 1 (Immediate Download): Up to 3 concurrent downloads from Picker `baseUrl=dv`,
        followed immediately by `DELETE /v1/sessions/{sessionId}`, then pushes to Stage 2 queue.
      - Stage 2 (Sequential Processing): Single consumer processing 1 bout at a time
        (ffmpeg compression -> Gemini bout analysis -> DB save + Gemini Files delete ->
         Opponent dossier synthesis -> temp disk cleanup).
    """

    def __init__(
        self,
        *,
        settings: Settings,
        repo: FencingRepositoryProtocol,
        picker_client: PhotosPickerClient,
        gemini_service: GeminiFencingService,
        gcs_sync: Optional[Any] = None,
    ) -> None:
        self.settings = settings
        self.repo = repo
        self.picker_client = picker_client
        self.gemini_service = gemini_service
        self.gcs_sync = gcs_sync
        self.stage2_queue: asyncio.Queue[str] = asyncio.Queue()
        self._worker_task: Optional[asyncio.Task[None]] = None
        self._stage1_tasks: set[asyncio.Task[None]] = set()
        self._stage1_tasks_by_job: dict[str, asyncio.Task[None]] = {}
        self._active_stage2_job_id: Optional[str] = None
        self._active_stage2_task: Optional[asyncio.Task[None]] = None
        self._cancelled_job_ids: set[str] = set()
        self._queued_job_ids: set[str] = set()
        self._live_status_detail: dict[str, str] = {}
        self._download_semaphore = asyncio.Semaphore(3)

    def get_live_status_detail(self, job_id: str) -> Optional[str]:
        return self._live_status_detail.get(job_id)

    @staticmethod
    def _format_mmss(seconds: float) -> str:
        total_secs = max(0, int(seconds))
        mins, secs = divmod(total_secs, 60)
        return f"{mins:02d}:{secs:02d}"

    @staticmethod
    def _is_gcs_uri(ref: str) -> bool:
        return isinstance(ref, str) and ref.startswith("gs://")

    def has_accessible_clips(self, clip_refs: list[str]) -> bool:
        if not clip_refs:
            return False
        for ref in clip_refs:
            if self._is_gcs_uri(ref):
                if self.gcs_sync is None:
                    return False
            elif not Path(ref).is_file():
                return False
        return True

    def start(self) -> None:
        self.settings.temp_storage_dir.mkdir(parents=True, exist_ok=True)
        if self._worker_task is None or self._worker_task.done():
            self._worker_task = asyncio.create_task(self._stage2_worker_loop(), name="stage2-worker")
        # Mark any orphaned Stage 1 downloads or unrecoverable Stage 2 jobs from a prior container
        for job in self.repo.list_jobs(limit=50):
            status = job.get("status")
            if status == "downloading":
                self.repo.update_job(
                    job["id"],
                    status="failed",
                    status_detail="Interrupted by server restart — please re-submit",
                    error_message="Download was interrupted when the server restarted. Delete this card and re-select the video(s).",
                    local_files=[],
                )
            elif status in ("downloaded", "compressing", "analyzing", "updating_dossier"):
                has_saved_bout = bool(job.get("bout_id") and self.repo.get_bout(job["bout_id"]))
                has_files = self.has_accessible_clips(job.get("local_files") or [])
                if has_saved_bout or has_files:
                    self.enqueue_stage2(job["id"])
                else:
                    self.repo.update_job(
                        job["id"],
                        status="failed",
                        status_detail="Interrupted by server restart — please re-submit",
                        error_message="Processing was interrupted when the server restarted and temporary clips were cleared.",
                        local_files=[],
                    )

    async def stop(self) -> None:
        for task in list(self._stage1_tasks):
            task.cancel()
        if self._active_stage2_task is not None and not self._active_stage2_task.done():
            self._active_stage2_task.cancel()
        if self._worker_task is not None:
            self._worker_task.cancel()
            try:
                await self._worker_task
            except asyncio.CancelledError:
                pass
            self._worker_task = None

    def enqueue_stage2(self, job_id: str) -> None:
        self._cancelled_job_ids.discard(job_id)
        if job_id not in self._queued_job_ids:
            self._queued_job_ids.add(job_id)
            self.stage2_queue.put_nowait(job_id)

    def cancel_job(self, job_id: str, *, delete_files: bool = False) -> None:
        self._cancelled_job_ids.add(job_id)
        stage1_task = self._stage1_tasks_by_job.get(job_id)
        if stage1_task is not None and not stage1_task.done():
            stage1_task.cancel()
        if (
            self._active_stage2_job_id == job_id
            and self._active_stage2_task is not None
            and not self._active_stage2_task.done()
        ):
            self._active_stage2_task.cancel()
        if delete_files:
            shutil.rmtree(self.settings.temp_storage_dir / job_id, ignore_errors=True)
            if self.gcs_sync is not None:
                self.gcs_sync.delete_job_clips(job_id)

    def launch_stage1_picker_download(
        self,
        *,
        job_id: str,
        session_id: str,
        access_token: str,
        video_items: list[dict[str, Any]],
    ) -> asyncio.Task[None]:
        self._cancelled_job_ids.discard(job_id)
        task = asyncio.create_task(
            self._run_stage1_download(
                job_id=job_id,
                session_id=session_id,
                access_token=access_token,
                video_items=video_items,
            ),
            name=f"stage1-download-{job_id[:8]}",
        )
        self._stage1_tasks.add(task)
        self._stage1_tasks_by_job[job_id] = task

        def _cleanup(t: asyncio.Task[None]) -> None:
            self._stage1_tasks.discard(t)
            if self._stage1_tasks_by_job.get(job_id) is t:
                self._stage1_tasks_by_job.pop(job_id, None)

        task.add_done_callback(_cleanup)
        return task

    async def _run_stage1_download(
        self,
        *,
        job_id: str,
        session_id: str,
        access_token: str,
        video_items: list[dict[str, Any]],
    ) -> None:
        job_dir = self.settings.temp_storage_dir / job_id
        raw_dir = job_dir / "raw"
        use_direct_gcs = (
            self.gcs_sync is not None
            and hasattr(self.gcs_sync, "clip_uri_and_writer_factory")
            and hasattr(self.picker_client.http_client, "stream_to_writer")
        )
        if not use_direct_gcs:
            raw_dir.mkdir(parents=True, exist_ok=True)
        total = len(video_items)
        completed_count = 0
        progress_lock = asyncio.Lock()
        downloaded_refs: list[Optional[str]] = [None] * total

        async def _download_one(idx: int, item: dict[str, Any]) -> None:
            nonlocal completed_count
            media_file = item.get("mediaFile") or {}
            base_url = media_file.get("baseUrl")
            if not base_url:
                raise RuntimeError(f"Picked video item {item.get('id')} is missing mediaFile.baseUrl.")
            safe_name = sanitize_filename(
                media_file.get("filename") or f"period_{idx + 1}.mp4",
                fallback=f"period_{idx + 1}.mp4",
            )
            clip_name = f"{idx + 1:02d}_{safe_name}"
            async with self._download_semaphore:
                if use_direct_gcs:
                    gcs_uri, writer_factory = self.gcs_sync.clip_uri_and_writer_factory(job_id, clip_name)
                    await self.picker_client.download_video_to_writer(access_token, base_url, writer_factory)
                    downloaded_refs[idx] = gcs_uri
                else:
                    dest = raw_dir / clip_name
                    await self.picker_client.download_video(access_token, base_url, dest)
                    if self.gcs_sync is not None:
                        gcs_uri = await asyncio.to_thread(self.gcs_sync.upload_clip, job_id, dest)
                        dest.unlink(missing_ok=True)
                        downloaded_refs[idx] = gcs_uri
                    else:
                        downloaded_refs[idx] = str(dest)
            async with progress_lock:
                completed_count += 1
                self.repo.update_job(
                    job_id,
                    status="downloading",
                    status_detail=f"Downloaded {completed_count} of {total} clip(s) from Google Photos...",
                )

        try:
            await asyncio.gather(*(_download_one(i, item) for i, item in enumerate(video_items)))
            ordered_paths = [ref for ref in downloaded_refs if ref is not None]
            if self.gcs_sync is not None:
                shutil.rmtree(job_dir, ignore_errors=True)
            # Immediately delete Google Photos Picker session once downloads finish
            try:
                await self.picker_client.delete_session(access_token, session_id)
            except Exception as cleanup_exc:
                logger.warning("Failed to delete Picker session %s after download: %s", session_id, cleanup_exc)

            self.repo.update_job(
                job_id,
                status="downloaded",
                status_detail="Downloaded (Queued for Analysis)",
                local_files=ordered_paths,
                clear_error=True,
            )
            self.enqueue_stage2(job_id)
        except Exception as exc:
            logger.exception("Stage 1 download failed for job %s", job_id)
            try:
                await self.picker_client.delete_session(access_token, session_id)
            except Exception:
                pass
            shutil.rmtree(job_dir, ignore_errors=True)
            if self.gcs_sync is not None:
                await asyncio.to_thread(self.gcs_sync.delete_job_clips, job_id)
            self.repo.update_job(
                job_id,
                status="failed",
                status_detail="Download from Google Photos failed",
                error_message=str(exc),
                local_files=[],
            )

    async def _stage2_worker_loop(self) -> None:
        while True:
            job_id = await self.stage2_queue.get()
            if job_id in self._cancelled_job_ids:
                self._queued_job_ids.discard(job_id)
                self.stage2_queue.task_done()
                continue
            self._active_stage2_job_id = job_id
            task = asyncio.create_task(
                self._process_stage2_job(job_id),
                name=f"stage2-job-{job_id[:8]}",
            )
            self._active_stage2_task = task
            try:
                await task
            except asyncio.CancelledError:
                if job_id in self._cancelled_job_ids:
                    logger.info("Stage 2 job %s cancelled by user", job_id)
                else:
                    raise
            except Exception:
                logger.exception("Unhandled error in Stage 2 worker for job %s", job_id)
            finally:
                self._active_stage2_job_id = None
                self._active_stage2_task = None
                self._queued_job_ids.discard(job_id)
                self.stage2_queue.task_done()

    async def _process_stage2_job(self, job_id: str) -> None:
        if job_id in self._cancelled_job_ids:
            return
        job = self.repo.get_job(job_id)
        if not job:
            return

        job_dir = self.settings.temp_storage_dir / job_id
        compressed_dir = job_dir / "compressed"
        compressed_paths: list[Path] = []
        metadata = job["metadata"]

        def _update_status_detail(status: str, detail: str) -> None:
            if job_id in self._cancelled_job_ids:
                return
            try:
                self.repo.update_job(job_id, status=status, status_detail=detail)
            except Exception:
                pass

        try:
            existing_bout = (
                self.repo.get_bout(job["bout_id"])
                if job.get("bout_id")
                else None
            )

            if existing_bout is not None:
                # Smart resume: video analysis already succeeded & bout is saved — only run Dossier step
                bout = existing_bout
            else:
                clip_refs: list[str] = list(job.get("local_files") or [])
                if not self.has_accessible_clips(clip_refs):
                    self.repo.update_job(
                        job_id,
                        status="failed",
                        status_detail="Missing downloaded source clips on disk",
                        error_message="Downloaded raw video files could not be found for processing.",
                    )
                    return

                # 1. Compression (ffmpeg 720p 24fps libx264 veryfast crf 26 aac 64k)
                # Fetch & compress one clip at a time so /tmp RAM only ever holds 1 raw clip
                raw_dir = job_dir / "raw"
                total = len(clip_refs)
                clip_filenames: list[str] = []
                for idx, ref in enumerate(clip_refs, start=1):
                    if job_id in self._cancelled_job_ids:
                        return
                    is_gcs = self._is_gcs_uri(ref)
                    if is_gcs:
                        clip_name = Path(ref.rsplit("/", 1)[-1]).name or f"clip_{idx}.mp4"
                        raw_path = raw_dir / clip_name
                        self.repo.update_job(
                            job_id,
                            status="compressing",
                            status_detail=f"Preparing clip {idx} of {total} for compression...",
                            clear_error=True,
                        )
                        await asyncio.to_thread(self.gcs_sync.download_clip, ref, raw_path)
                    else:
                        raw_path = Path(ref)
                        clip_name = raw_path.name

                    clip_filenames.append(clip_name)
                    self.repo.update_job(
                        job_id,
                        status="compressing",
                        status_detail=f"Compressing clip {idx} of {total} (720p H.264)...",
                        clear_error=True,
                    )
                    out_path = compressed_dir / f"{raw_path.stem}_720p.mp4"

                    def _on_compress_progress(
                        pct: Optional[int],
                        cur_sec: float,
                        tot_sec: Optional[float],
                        clip_idx: int = idx,
                        clip_total: int = total,
                    ) -> None:
                        cur_str = self._format_mmss(cur_sec)
                        if pct is not None and tot_sec:
                            tot_str = self._format_mmss(tot_sec)
                            self._live_status_detail[job_id] = (
                                f"Compressing clip {clip_idx} of {clip_total} ({pct}% · {cur_str} / {tot_str})..."
                            )
                        else:
                            self._live_status_detail[job_id] = (
                                f"Compressing clip {clip_idx} of {clip_total} ({cur_str})..."
                            )

                    try:
                        await compress_video_clip(
                            raw_path,
                            out_path,
                            on_progress=_on_compress_progress,
                        )
                    finally:
                        self._live_status_detail.pop(job_id, None)
                        # Immediately free /tmp RAM for GCS-staged raw clips once compressed
                        if is_gcs:
                            raw_path.unlink(missing_ok=True)
                    compressed_paths.append(out_path)

                if job_id in self._cancelled_job_ids:
                    return

                # 2. Gemini Files API upload + Bout Analysis (Schema A)
                self.repo.update_job(
                    job_id,
                    status="analyzing",
                    status_detail=f"Uploading {total} clip(s) to Gemini...",
                )
                fencer_profile = self.repo.get_fencer_by_name(metadata["fencer_name"])
                existing_dossier: Optional[dict[str, Any]] = None
                existing_opponent = self.repo.get_opponent_by_name(metadata.get("opponent_name", ""))
                if existing_opponent:
                    existing_dossier = self.repo.get_opponent_dossier_row(
                        existing_opponent["id"],
                        metadata["fencer_name"],
                    )
                analysis = await asyncio.to_thread(
                    self.gemini_service.analyze_bout_videos,
                    clip_paths=compressed_paths,
                    metadata=metadata,
                    fencer_profile=fencer_profile,
                    existing_dossier=existing_dossier,
                    on_status=lambda msg: _update_status_detail("analyzing", msg),
                )
                analysis = reconcile_bout_analysis(analysis, metadata)

                if job_id in self._cancelled_job_ids:
                    return

                bout = self.repo.create_bout_from_analysis(
                    job_id=job_id,
                    metadata=metadata,
                    clip_filenames=clip_filenames,
                    analysis=analysis,
                )
                self.repo.update_job(job_id, bout_id=bout["id"])

                if self.gcs_sync is not None and compressed_paths:
                    saved_video_paths: list[str] = []
                    for idx, comp_path in enumerate(compressed_paths, start=1):
                        if not comp_path.exists():
                            continue
                        try:
                            obj_name = await asyncio.to_thread(
                                self.gcs_sync.upload_bout_video,
                                bout["id"],
                                idx,
                                comp_path,
                            )
                            saved_video_paths.append(obj_name)
                        except Exception:
                            logger.warning(
                                "Failed to persist compressed clip %d for bout %s to GCS",
                                idx,
                                bout["id"],
                                exc_info=True,
                            )
                    if saved_video_paths:
                        self.repo.update_bout_video_paths(bout["id"], saved_video_paths)

            if job_id in self._cancelled_job_ids:
                return

            replace_bout_id = (metadata.get("replace_bout_id") or "").strip()
            replaced_old = False
            if replace_bout_id and replace_bout_id != bout["id"]:
                replaced_old = self.repo.delete_bout(replace_bout_id)
                if replaced_old:
                    if self.gcs_sync is not None:
                        await asyncio.to_thread(self.gcs_sync.delete_bout_videos, replace_bout_id)
                    logger.info(
                        "Replaced existing bout %s with newly analyzed bout %s",
                        replace_bout_id,
                        bout["id"],
                    )

            # 3. Living Opponent Scouting Report Updater (Schema B)
            self.repo.update_job(
                job_id,
                status="updating_dossier",
                status_detail=f"Updating scouting report for {bout['opponent_name']}...",
                clear_error=True,
            )
            await self.resynthesize_opponent_dossier(
                opponent_id=bout["opponent_id"],
                fencer_name=bout["fencer_name"],
                latest_bout=bout,
                ignore_existing_dossier=replaced_old,
                on_status=lambda msg: _update_status_detail("updating_dossier", msg),
            )

            if job_id in self._cancelled_job_ids:
                return

            # 4. Cleanup temporary raw & compressed local + GCS staged files after full completion
            shutil.rmtree(job_dir, ignore_errors=True)
            if self.gcs_sync is not None:
                await asyncio.to_thread(self.gcs_sync.delete_job_clips, job_id)
            self.repo.update_job(
                job_id,
                status="complete",
                status_detail="Analysis & Scouting Report complete",
                local_files=[],
                clear_error=True,
            )
        except asyncio.CancelledError:
            shutil.rmtree(compressed_dir, ignore_errors=True)
            raise
        except Exception as exc:
            if job_id in self._cancelled_job_ids:
                shutil.rmtree(compressed_dir, ignore_errors=True)
                return
            logger.exception("Stage 2 processing failed for job %s", job_id)
            # Clean compressed outputs on failure while preserving raw files so retry works without Picker
            shutil.rmtree(compressed_dir, ignore_errors=True)
            latest_job = self.repo.get_job(job_id)
            has_saved_bout = bool(latest_job and latest_job.get("bout_id"))
            self.repo.update_job(
                job_id,
                status="failed",
                status_detail=(
                    "Bout saved — Scouting Report update failed (ready to retry)"
                    if has_saved_bout
                    else "Analysis failed — ready to retry"
                ),
                error_message=str(exc),
            )

    async def resynthesize_opponent_dossier(
        self,
        *,
        opponent_id: int,
        fencer_name: Optional[str] = None,
        latest_bout: Optional[dict[str, Any]] = None,
        on_status: Optional[Any] = None,
        ignore_existing_dossier: bool = False,
    ) -> dict[str, Any]:
        target_fencer = (fencer_name or (latest_bout or {}).get("fencer_name") or "").strip()
        if not target_fencer:
            all_opp_bouts = self.repo.list_bouts_for_opponent(opponent_id)
            if all_opp_bouts:
                target_fencer = all_opp_bouts[0]["fencer_name"]

        card = self.repo.get_opponent_scouting_card(opponent_id, fencer_name=target_fencer or None)
        if not card:
            raise ValueError(f"Opponent {opponent_id} not found.")
        all_bouts = card["bouts"]
        target_bout = latest_bout
        if target_bout is None:
            if not all_bouts:
                raise ValueError("Cannot synthesize dossier without at least one analyzed bout.")
            target_bout = self.repo.get_bout(all_bouts[0]["id"])
        assert target_bout is not None
        if not target_fencer:
            target_fencer = (target_bout.get("fencer_name") or "").strip()

        other_fencer_bouts = [
            b
            for b in self.repo.list_bouts_for_opponent(opponent_id)
            if target_fencer and b["fencer_name"].strip().lower() != target_fencer.lower()
        ]

        dossier_output = await asyncio.to_thread(
            self.gemini_service.synthesize_opponent_dossier,
            opponent=card["opponent"],
            existing_dossier=None if ignore_existing_dossier else card["dossier"],
            latest_bout=target_bout,
            all_bouts_summary=all_bouts,
            top_tendencies=card["top_tendencies"],
            target_fencer_name=target_fencer or None,
            other_fencer_bouts_summary=other_fencer_bouts or None,
            on_status=on_status,
        )
        self.repo.upsert_opponent_dossier(opponent_id, dossier_output, fencer_name=target_fencer)
        updated_card = self.repo.get_opponent_scouting_card(opponent_id, fencer_name=target_fencer or None)
        assert updated_card is not None
        return updated_card

    async def reconcile_opponent_dossier_after_bout_delete(
        self, opponent_id: int, fencer_name: Optional[str] = None
    ) -> str:
        """Re-synthesize an opponent's scouting report from remaining bouts for that fencer, or delete it if none remain."""
        cleaned_fencer = (fencer_name or "").strip() or None
        card = self.repo.get_opponent_scouting_card(opponent_id, fencer_name=cleaned_fencer)
        if not card or not card.get("bouts"):
            self.repo.delete_opponent_dossier(opponent_id, fencer_name=cleaned_fencer)
            return "deleted"
        await self.resynthesize_opponent_dossier(
            opponent_id=opponent_id,
            fencer_name=cleaned_fencer,
            ignore_existing_dossier=True,
        )
        return "updated"

    async def resynthesize_bout_and_dossier(self, *, bout_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
        """Re-synthesize the Bout Report summary from edited touches, then update the Opponent Scouting Report."""
        bout = self.repo.get_bout(bout_id)
        if not bout:
            raise ValueError(f"Bout {bout_id} not found.")
        if hasattr(self.gemini_service, "resynthesize_bout_summary"):
            refreshed = await asyncio.to_thread(
                self.gemini_service.resynthesize_bout_summary,
                bout=bout,
            )
            updated_bout = self.repo.update_bout_summary_sections(bout_id, refreshed)
            if updated_bout is not None:
                bout = updated_bout
        card = await self.resynthesize_opponent_dossier(
            opponent_id=bout["opponent_id"],
            fencer_name=bout["fencer_name"],
            latest_bout=bout,
        )
        return bout, card
