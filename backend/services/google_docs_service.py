from __future__ import annotations

import difflib
import hashlib
import io
import re
import xml.etree.ElementTree as ET
import zipfile
from typing import Any, Optional

from backend.services.http_client import HttpTransportProtocol

GOOGLE_DOCS_API_BASE = "https://docs.googleapis.com/v1/documents"

_DOC_URL_RE = re.compile(r"/document/(?:u/\d+/)?d/([a-zA-Z0-9_-]{10,})")
_RAW_DOC_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{15,}$")


class GoogleDocsError(RuntimeError):
    """Raised when reading a Google Doc fails."""

    def __init__(self, message: str, *, reauth_required: bool = False, status_code: int = 502):
        super().__init__(message)
        self.reauth_required = reauth_required
        self.status_code = status_code


def extract_google_doc_id(doc_url_or_id: str) -> Optional[str]:
    raw = (doc_url_or_id or "").strip()
    if not raw:
        return None
    m = _DOC_URL_RE.search(raw)
    if m:
        return m.group(1)
    if _RAW_DOC_ID_RE.match(raw):
        return raw
    return None


def compute_notes_hash(text: str) -> str:
    normalized = "\n".join(line.rstrip() for line in (text or "").strip().splitlines())
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def extract_incremental_doc_changes(previous_text: str, current_text: str) -> str:
    """Return only newly added or modified lines compared to the last synced Google Doc snapshot."""
    prev_clean = (previous_text or "").strip()
    curr_clean = (current_text or "").strip()
    if not prev_clean:
        return curr_clean

    prev_lines = [line.rstrip() for line in prev_clean.splitlines() if line.strip()]
    curr_lines = [line.rstrip() for line in curr_clean.splitlines() if line.strip()]
    matcher = difflib.SequenceMatcher(None, prev_lines, curr_lines)
    added_or_changed: list[str] = []
    for tag, _i1, _i2, j1, j2 in matcher.get_opcodes():
        if tag in ("insert", "replace"):
            added_or_changed.extend(curr_lines[j1:j2])
    return "\n".join(added_or_changed).strip()


def _extract_structural_elements_text(elements: list[dict[str, Any]]) -> list[str]:
    chunks: list[str] = []
    for elem in elements or []:
        if not isinstance(elem, dict):
            continue
        paragraph = elem.get("paragraph")
        if isinstance(paragraph, dict):
            line_parts: list[str] = []
            for pe in paragraph.get("elements") or []:
                if not isinstance(pe, dict):
                    continue
                text_run = pe.get("textRun")
                if isinstance(text_run, dict) and text_run.get("content"):
                    line_parts.append(str(text_run["content"]))
            joined = "".join(line_parts).replace("\u000b", "\n").strip()
            if joined:
                chunks.append(joined)
        table = elem.get("table")
        if isinstance(table, dict):
            for row in table.get("tableRows") or []:
                if not isinstance(row, dict):
                    continue
                cell_texts: list[str] = []
                for cell in row.get("tableCells") or []:
                    if not isinstance(cell, dict):
                        continue
                    cell_lines = _extract_structural_elements_text(cell.get("content") or [])
                    if cell_lines:
                        cell_texts.append(" ".join(cell_lines))
                if cell_texts:
                    chunks.append(" | ".join(cell_texts))
    return chunks


def _collect_tabs_text(tabs: list[dict[str, Any]]) -> list[str]:
    out: list[str] = []
    for tab in tabs or []:
        if not isinstance(tab, dict):
            continue
        props = tab.get("tabProperties") or {}
        tab_title = str(props.get("title") or "").strip()
        doc_tab = tab.get("documentTab") or {}
        body = doc_tab.get("body") or {}
        lines = _extract_structural_elements_text(body.get("content") or [])
        if lines:
            if tab_title and tab_title.lower() != "tab 1":
                out.append(f"## {tab_title}")
            out.extend(lines)
        child_tabs = tab.get("childTabs") or []
        if child_tabs:
            out.extend(_collect_tabs_text(child_tabs))
    return out


def extract_plain_text_from_doc_json(doc_json: dict[str, Any]) -> str:
    tabs = doc_json.get("tabs")
    if isinstance(tabs, list) and tabs:
        lines = _collect_tabs_text(tabs)
        if lines:
            return "\n".join(lines).strip()
    body = doc_json.get("body") or {}
    lines = _extract_structural_elements_text(body.get("content") or [])
    return "\n".join(lines).strip()


def extract_text_from_docx_bytes(raw_bytes: bytes) -> str:
    """Extract readable text from a .docx Word document using Python stdlib only."""
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            xml_bytes = zf.read("word/document.xml")
    except Exception as exc:
        raise ValueError(f"Could not read .docx file: {exc}") from exc

    root = ET.fromstring(xml_bytes)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    paragraphs: list[str] = []
    for p in root.findall(".//w:p", ns):
        runs = [t.text for t in p.findall(".//w:t", ns) if t.text]
        line = "".join(runs).strip()
        if line:
            paragraphs.append(line)
    return "\n".join(paragraphs).strip()


async def fetch_google_doc_text(
    *,
    access_token: str,
    doc_url_or_id: str,
    http_client: HttpTransportProtocol,
) -> tuple[str, str]:
    doc_id = extract_google_doc_id(doc_url_or_id)
    if not doc_id:
        raise GoogleDocsError(
            "Invalid Google Doc link. Paste a full Google Docs URL or document ID.",
            status_code=400,
        )

    url = f"{GOOGLE_DOCS_API_BASE}/{doc_id}?includeTabsContent=true"
    resp = await http_client.request(
        "GET",
        url,
        headers={"Authorization": f"Bearer {access_token}"},
        timeout=30.0,
    )

    if resp.status in (401, 403):
        body_lower = resp.text.lower()
        google_msg = ""
        try:
            err_payload = resp.json()
            if isinstance(err_payload, dict) and isinstance(err_payload.get("error"), dict):
                google_msg = str(err_payload["error"].get("message") or "").strip()
        except Exception:
            pass
        needs_reauth = (
            resp.status == 401
            or "insufficient" in body_lower
            or "scope" in body_lower
            or "access_token_scope_insufficient" in body_lower
        )
        if needs_reauth:
            raise GoogleDocsError(
                "Google Docs access is not authorized on your current session. Sign in again to grant read-only Google Docs access.",
                reauth_required=True,
                status_code=403,
            )
        if (
            "service_disabled" in body_lower
            or "has not been used in project" in body_lower
            or "api has not been used" in body_lower
            or "it is disabled" in body_lower
        ):
            raise GoogleDocsError(
                f"Google Docs API is not enabled in your Google Cloud project yet. Enable 'Google Docs API' in Google Cloud Console and retry. ({google_msg or 'SERVICE_DISABLED'})",
                reauth_required=False,
                status_code=403,
            )
        detail_suffix = f" ({google_msg})" if google_msg else ""
        raise GoogleDocsError(
            f"Your signed-in Google account does not have permission to view this Google Doc.{detail_suffix}",
            reauth_required=False,
            status_code=403,
        )

    if resp.status == 404:
        raise GoogleDocsError(
            "Google Doc not found. Check the link and make sure it is shared with your signed-in Google account.",
            status_code=404,
        )

    if resp.status >= 400:
        raise GoogleDocsError(
            f"Google Docs API error ({resp.status}): {resp.text[:240]}",
            status_code=502,
        )

    doc_json = resp.json()
    title = str(doc_json.get("title") or "Google Doc").strip()
    plain_text = extract_plain_text_from_doc_json(doc_json)
    return title, plain_text
