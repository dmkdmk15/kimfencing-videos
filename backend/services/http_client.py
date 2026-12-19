from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Protocol
import urllib3


@dataclass
class HttpResponse:
    status: int
    body: bytes
    headers: dict[str, str]

    def json(self) -> Any:
        return json.loads(self.body.decode("utf-8"))

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")


class HttpTransportProtocol(Protocol):
    async def request(
        self,
        method: str,
        url: str,
        *,
        headers: Optional[dict[str, str]] = None,
        json_body: Optional[dict[str, Any]] = None,
        form_data: Optional[dict[str, str]] = None,
        timeout: float = 30.0,
    ) -> HttpResponse: ...

    async def stream_to_file(
        self,
        url: str,
        dest_path: Path,
        *,
        headers: Optional[dict[str, str]] = None,
        timeout: float = 300.0,
    ) -> int: ...


class Urllib3HttpTransport:
    """Production HTTP transport backed by urllib3 (zero extra third-party dependencies)."""

    def __init__(self) -> None:
        self._pool = urllib3.PoolManager(
            num_pools=16,
            maxsize=16,
            retries=urllib3.Retry(total=2, backoff_factor=0.3, status_forcelist=[502, 503, 504]),
        )

    def _sync_request(
        self,
        method: str,
        url: str,
        *,
        headers: Optional[dict[str, str]] = None,
        json_body: Optional[dict[str, Any]] = None,
        form_data: Optional[dict[str, str]] = None,
        timeout: float = 30.0,
    ) -> HttpResponse:
        req_headers = dict(headers or {})
        body: Optional[bytes] = None
        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        elif form_data is not None:
            from urllib.parse import urlencode

            body = urlencode(form_data).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")

        resp = self._pool.request(
            method.upper(),
            url,
            body=body,
            headers=req_headers,
            timeout=timeout,
            redirect=True,
        )
        return HttpResponse(
            status=resp.status,
            body=resp.data or b"",
            headers={k.lower(): v for k, v in resp.headers.items()},
        )

    async def request(
        self,
        method: str,
        url: str,
        *,
        headers: Optional[dict[str, str]] = None,
        json_body: Optional[dict[str, Any]] = None,
        form_data: Optional[dict[str, str]] = None,
        timeout: float = 30.0,
    ) -> HttpResponse:
        return await asyncio.to_thread(
            self._sync_request,
            method,
            url,
            headers=headers,
            json_body=json_body,
            form_data=form_data,
            timeout=timeout,
        )

    def _sync_stream_to_file(
        self,
        url: str,
        dest_path: Path,
        *,
        headers: Optional[dict[str, str]] = None,
        timeout: float = 300.0,
    ) -> int:
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        resp = self._pool.request(
            "GET",
            url,
            headers=dict(headers or {}),
            preload_content=False,
            timeout=urllib3.Timeout(connect=30.0, read=timeout),
            redirect=True,
        )
        try:
            if resp.status >= 400:
                err_body = resp.read(2048).decode("utf-8", errors="replace")
                raise RuntimeError(f"Download failed with HTTP {resp.status}: {err_body}")
            written = 0
            with dest_path.open("wb") as fh:
                for chunk in resp.stream(262144):
                    if chunk:
                        fh.write(chunk)
                        written += len(chunk)
            return written
        finally:
            resp.release_conn()

    def _sync_stream_to_writer(
        self,
        url: str,
        writer_factory: Any,
        *,
        headers: Optional[dict[str, str]] = None,
        timeout: float = 300.0,
    ) -> int:
        resp = self._pool.request(
            "GET",
            url,
            headers=dict(headers or {}),
            preload_content=False,
            timeout=urllib3.Timeout(connect=30.0, read=timeout),
            redirect=True,
        )
        try:
            if resp.status >= 400:
                err_body = resp.read(2048).decode("utf-8", errors="replace")
                raise RuntimeError(f"Download failed with HTTP {resp.status}: {err_body}")
            written = 0
            with writer_factory() as fh:
                for chunk in resp.stream(262144):
                    if chunk:
                        fh.write(chunk)
                        written += len(chunk)
            return written
        finally:
            resp.release_conn()

    async def stream_to_file(
        self,
        url: str,
        dest_path: Path,
        *,
        headers: Optional[dict[str, str]] = None,
        timeout: float = 300.0,
    ) -> int:
        return await asyncio.to_thread(
            self._sync_stream_to_file,
            url,
            dest_path,
            headers=headers,
            timeout=timeout,
        )

    async def stream_to_writer(
        self,
        url: str,
        writer_factory: Any,
        *,
        headers: Optional[dict[str, str]] = None,
        timeout: float = 300.0,
    ) -> int:
        return await asyncio.to_thread(
            self._sync_stream_to_writer,
            url,
            writer_factory,
            headers=headers,
            timeout=timeout,
        )
