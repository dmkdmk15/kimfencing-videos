from __future__ import annotations

import logging
import os
import sqlite3
import tempfile
import threading
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)


class GcsSqliteSync:
    """Persists a local SQLite database file to Google Cloud Storage across Cloud Run restarts.

    - On container startup, downloads the latest snapshot from ``gs://<bucket>/<object>`` if it exists.
    - After each committed write transaction, creates an ACID-consistent SQLite backup snapshot
      (safe with WAL mode) and uploads it atomically to GCS.
    """

    def __init__(
        self,
        *,
        db_path: Path,
        bucket_name: str,
        object_name: str = "db/kimfencing.db",
        client: Optional[Any] = None,
    ) -> None:
        self.db_path = Path(db_path)
        self.bucket_name = bucket_name.strip()
        self.object_name = object_name.strip().lstrip("/") or "db/kimfencing.db"
        self._client = client
        self._lock = threading.Lock()
        self._timer_lock = threading.Lock()
        self._timer: Optional[threading.Timer] = None
        self._dirty = False
        self._suppress_uploads = False

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        from google.cloud import storage  # type: ignore

        self._client = storage.Client()
        return self._client

    def _get_blob(self) -> Any:
        client = self._get_client()
        bucket = client.bucket(self.bucket_name)
        return bucket.blob(self.object_name)

    def download_if_exists(self) -> bool:
        """Restore SQLite database from GCS if a remote snapshot exists."""
        if not self.bucket_name or str(self.db_path) == ":memory:":
            return False
        with self._lock:
            blob = self._get_blob()
            if not blob.exists():
                logger.info(
                    "No existing SQLite snapshot at gs://%s/%s; starting fresh.",
                    self.bucket_name,
                    self.object_name,
                )
                return False

            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(
                prefix="gcs_restore_", suffix=".db", dir=str(self.db_path.parent)
            )
            os.close(fd)
            tmp_path = Path(tmp_name)
            try:
                blob.download_to_filename(str(tmp_path))
                # Remove any stale WAL/SHM sidecars before swapping in the clean snapshot
                for suffix in ("-wal", "-shm"):
                    sidecar = Path(f"{self.db_path}{suffix}")
                    if sidecar.exists():
                        sidecar.unlink()
                os.replace(tmp_path, self.db_path)
                logger.info(
                    "Restored SQLite database from gs://%s/%s -> %s",
                    self.bucket_name,
                    self.object_name,
                    self.db_path,
                )
                return True
            finally:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)

    def upload_snapshot(self) -> bool:
        """Create a consistent SQLite backup snapshot and upload it to GCS."""
        if (
            self._suppress_uploads
            or not self.bucket_name
            or str(self.db_path) == ":memory:"
            or not self.db_path.is_file()
        ):
            return False

        with self._timer_lock:
            self._dirty = False

        with self._lock:
            fd, tmp_name = tempfile.mkstemp(
                prefix="gcs_backup_", suffix=".db", dir=str(self.db_path.parent)
            )
            os.close(fd)
            tmp_path = Path(tmp_name)
            try:
                src = sqlite3.connect(str(self.db_path), timeout=15.0)
                dst = sqlite3.connect(str(tmp_path))
                try:
                    src.backup(dst)
                finally:
                    dst.close()
                    src.close()

                blob = self._get_blob()
                blob.upload_from_filename(
                    str(tmp_path),
                    content_type="application/vnd.sqlite3",
                )
                return True
            except Exception:
                logger.exception(
                    "Failed to upload SQLite snapshot to gs://%s/%s",
                    self.bucket_name,
                    self.object_name,
                )
                return False
            finally:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)

    def schedule_upload(self, delay: float = 1.5) -> None:
        """Coalesce bursts of DB writes into a single background GCS upload."""
        if (
            self._suppress_uploads
            or not self.bucket_name
            or str(self.db_path) == ":memory:"
        ):
            return
        with self._timer_lock:
            self._dirty = True
            if self._timer is not None:
                self._timer.cancel()
            timer = threading.Timer(delay, self._run_scheduled_upload)
            timer.daemon = True
            self._timer = timer
            timer.start()

    def _run_scheduled_upload(self) -> None:
        with self._timer_lock:
            self._timer = None
            if not self._dirty:
                return
        self.upload_snapshot()

    def flush(self, force: bool = False) -> bool:
        """Cancel any pending debounced upload and immediately persist if dirty or forced."""
        with self._timer_lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            should_upload = force or self._dirty
        if should_upload:
            return self.upload_snapshot()
        return False

    def run_without_upload(self, fn: Any) -> Any:
        """Run initialization/migration without triggering redundant mid-startup uploads."""
        self._suppress_uploads = True
        try:
            return fn()
        finally:
            self._suppress_uploads = False

    def upload_clip(self, job_id: str, local_path: Path) -> str:
        """Upload a downloaded raw clip to GCS temp staging and return its gs:// URI."""
        object_name = f"tmp_clips/{job_id}/{local_path.name}"
        client = self._get_client()
        blob = client.bucket(self.bucket_name).blob(object_name)
        blob.upload_from_filename(str(local_path), content_type="video/mp4")
        return f"gs://{self.bucket_name}/{object_name}"

    def clip_uri_and_writer_factory(self, job_id: str, clip_name: str) -> tuple[str, Any]:
        """Return (gs:// URI, writer_factory) that streams chunks directly to GCS without touching /tmp."""
        object_name = f"tmp_clips/{job_id}/{clip_name}"
        gcs_uri = f"gs://{self.bucket_name}/{object_name}"

        def _open_writer() -> Any:
            client = self._get_client()
            blob = client.bucket(self.bucket_name).blob(object_name)
            return blob.open("wb", content_type="video/mp4", chunk_size=8 * 1024 * 1024)

        return gcs_uri, _open_writer

    def download_clip(self, gcs_uri: str, dest_path: Path) -> Path:
        """Download a staged clip from gs://<bucket>/<object> to local /tmp for compression."""
        prefix = "gs://"
        if not gcs_uri.startswith(prefix):
            raise ValueError(f"Invalid GCS URI: {gcs_uri}")
        remainder = gcs_uri[len(prefix):]
        bucket_name, object_name = remainder.split("/", 1)
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        client = self._get_client()
        blob = client.bucket(bucket_name).blob(object_name)
        blob.download_to_filename(str(dest_path))
        return dest_path

    def delete_job_clips(self, job_id: str) -> None:
        """Delete all staged temporary clips for a job from GCS."""
        if not self.bucket_name:
            return
        try:
            client = self._get_client()
            bucket = client.bucket(self.bucket_name)
            for blob in bucket.list_blobs(prefix=f"tmp_clips/{job_id}/"):
                try:
                    blob.delete()
                except Exception:
                    pass
        except Exception:
            logger.warning("Failed to clean up staged GCS clips for job %s", job_id, exc_info=True)

    def upload_bout_video(self, bout_id: str, clip_index: int, local_path: Path) -> str:
        """Persist a compressed 720p bout clip to GCS and return its object name."""
        object_name = f"videos/{bout_id}/period_{clip_index}.mp4"
        client = self._get_client()
        blob = client.bucket(self.bucket_name).blob(object_name)
        blob.upload_from_filename(str(local_path), content_type="video/mp4")
        return object_name

    def delete_bout_videos(self, bout_id: str) -> None:
        """Delete all persisted compressed video clips for a bout from GCS."""
        if not self.bucket_name:
            return
        try:
            client = self._get_client()
            bucket = client.bucket(self.bucket_name)
            for blob in bucket.list_blobs(prefix=f"videos/{bout_id}/"):
                try:
                    blob.delete()
                except Exception:
                    pass
        except Exception:
            logger.warning("Failed to clean up persisted GCS videos for bout %s", bout_id, exc_info=True)

    def get_video_blob(self, object_name: str) -> Any:
        """Fetch a persisted bout video blob with metadata (size/content_type) populated."""
        client = self._get_client()
        blob = client.bucket(self.bucket_name).blob(object_name)
        if not blob.exists():
            return None
        blob.reload()
        return blob
