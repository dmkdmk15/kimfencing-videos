from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

from backend.services.http_client import HttpTransportProtocol

PICKER_BASE_URL = "https://photospicker.googleapis.com/v1"
NATURAL_SPLIT_RE = re.compile(r"(\d+)")


def parse_duration_ms(duration_str: Any, default_ms: int = 3000) -> int:
    if not isinstance(duration_str, str):
        return default_ms
    cleaned = duration_str.strip()
    if cleaned.endswith("s"):
        cleaned = cleaned[:-1]
    try:
        seconds = float(cleaned)
        return max(1000, int(round(seconds * 1000)))
    except ValueError:
        return default_ms


def parse_duration_sec(duration_str: Any, default_sec: int = 1800) -> int:
    if not isinstance(duration_str, str):
        return default_sec
    cleaned = duration_str.strip()
    if cleaned.endswith("s"):
        cleaned = cleaned[:-1]
    try:
        return max(30, int(round(float(cleaned))))
    except ValueError:
        return default_sec


def natural_sort_key(text: str) -> list[Any]:
    return [int(part) if part.isdigit() else part.lower() for part in NATURAL_SPLIT_RE.split(text or "")]


def sanitize_filename(raw_name: str, fallback: str = "clip.mp4") -> str:
    base = Path(raw_name or fallback).name
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    if not safe:
        safe = fallback
    if "." not in safe:
        safe = f"{safe}.mp4"
    return safe


def filter_and_sort_video_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    videos: list[dict[str, Any]] = []
    for item in items:
        item_type = (item.get("type") or "").upper()
        media_file = item.get("mediaFile") or {}
        mime_type = (media_file.get("mimeType") or "").lower()
        if item_type == "VIDEO" or mime_type.startswith("video/"):
            videos.append(item)

    videos.sort(
        key=lambda it: (
            it.get("createTime") or "9999-12-31T23:59:59Z",
            natural_sort_key((it.get("mediaFile") or {}).get("filename") or it.get("id") or ""),
        )
    )
    return videos


class PhotosPickerClient:
    def __init__(self, http_client: HttpTransportProtocol) -> None:
        self.http_client = http_client

    async def create_session(self, access_token: str) -> dict[str, Any]:
        resp = await self.http_client.request(
            "POST",
            f"{PICKER_BASE_URL}/sessions",
            headers={"Authorization": f"Bearer {access_token}"},
            json_body={},
            timeout=20.0,
        )
        if resp.status >= 400:
            raise RuntimeError(f"Photos Picker create session failed ({resp.status}): {resp.text}")
        data = resp.json()
        polling = data.get("pollingConfig") or {}
        picker_uri = data["pickerUri"]
        autoclose_uri = picker_uri if picker_uri.endswith("/autoclose") else f"{picker_uri.rstrip('/')}/autoclose"
        return {
            "session_id": data["id"],
            "picker_uri": picker_uri,
            "autoclose_uri": autoclose_uri,
            "poll_interval_ms": parse_duration_ms(polling.get("pollInterval"), 3000),
            "timeout_in_sec": parse_duration_sec(polling.get("timeoutIn"), 1800),
        }

    async def get_session(self, access_token: str, session_id: str) -> dict[str, Any]:
        resp = await self.http_client.request(
            "GET",
            f"{PICKER_BASE_URL}/sessions/{session_id}",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=20.0,
        )
        if resp.status >= 400:
            raise RuntimeError(f"Photos Picker get session failed ({resp.status}): {resp.text}")
        data = resp.json()
        polling = data.get("pollingConfig") or {}
        return {
            "session_id": data.get("id", session_id),
            "media_items_set": bool(data.get("mediaItemsSet", False)),
            "poll_interval_ms": parse_duration_ms(polling.get("pollInterval"), 3000),
            "timeout_in_sec": parse_duration_sec(polling.get("timeoutIn"), 1800),
        }

    async def list_video_items(self, access_token: str, session_id: str) -> list[dict[str, Any]]:
        all_items: list[dict[str, Any]] = []
        page_token: str | None = None
        while True:
            query: dict[str, Any] = {"sessionId": session_id, "pageSize": 100}
            if page_token:
                query["pageToken"] = page_token
            url = f"{PICKER_BASE_URL}/mediaItems?{urlencode(query)}"
            resp = await self.http_client.request(
                "GET",
                url,
                headers={"Authorization": f"Bearer {access_token}"},
                timeout=30.0,
            )
            if resp.status >= 400:
                raise RuntimeError(f"Photos Picker mediaItems.list failed ({resp.status}): {resp.text}")
            data = resp.json()
            all_items.extend(data.get("mediaItems") or [])
            page_token = data.get("nextPageToken")
            if not page_token:
                break
        return filter_and_sort_video_items(all_items)

    async def download_video(self, access_token: str, base_url: str, dest_path: Path) -> int:
        download_url = base_url if base_url.endswith("=dv") else f"{base_url}=dv"
        headers = {"Authorization": f"Bearer {access_token}"}
        last_exc: Exception | None = None
        for attempt in range(1, 4):
            try:
                return await self.http_client.stream_to_file(
                    download_url,
                    dest_path,
                    headers=headers,
                    timeout=300.0,
                )
            except Exception as exc:
                last_exc = exc
                if attempt < 3:
                    await asyncio.sleep(1.5 * attempt)
        assert last_exc is not None
        raise last_exc

    async def download_video_to_writer(self, access_token: str, base_url: str, writer_factory: Any) -> int:
        download_url = base_url if base_url.endswith("=dv") else f"{base_url}=dv"
        headers = {"Authorization": f"Bearer {access_token}"}
        last_exc: Exception | None = None
        for attempt in range(1, 4):
            try:
                return await self.http_client.stream_to_writer(
                    download_url,
                    writer_factory,
                    headers=headers,
                    timeout=300.0,
                )
            except Exception as exc:
                last_exc = exc
                if attempt < 3:
                    await asyncio.sleep(1.5 * attempt)
        assert last_exc is not None
        raise last_exc

    async def delete_session(self, access_token: str, session_id: str) -> None:
        resp = await self.http_client.request(
            "DELETE",
            f"{PICKER_BASE_URL}/sessions/{session_id}",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=15.0,
        )
        if resp.status >= 400 and resp.status != 404:
            raise RuntimeError(f"Photos Picker delete session failed ({resp.status}): {resp.text}")
