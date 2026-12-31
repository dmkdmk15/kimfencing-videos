from __future__ import annotations

import asyncio
import http.cookiejar
import json
import socket
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import av
import uvicorn
from PIL import Image

from backend.config import Settings
from backend.db.repository import SQLiteFencingRepository
from backend.main import create_app
from backend.schemas import BOUT_ANALYSIS_JSON_SCHEMA, OPPONENT_DOSSIER_JSON_SCHEMA
from backend.services.compressor import build_ffmpeg_command
from backend.services.http_client import HttpResponse


def make_synthetic_mp4(dest: Path, *, width: int = 1280, height: int = 720, fps: int = 30, seconds: int = 1) -> bytes:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with av.open(str(dest), mode="w", format="mp4") as container:
        v_stream = container.add_stream("libx264", rate=fps)
        v_stream.width = width
        v_stream.height = height
        v_stream.pix_fmt = "yuv420p"
        for i in range(fps * seconds):
            img = Image.new("RGB", (width, height), ((i * 15) % 255, 120, 200))
            frame = av.VideoFrame.from_image(img)
            frame.pts = i
            for pkt in v_stream.encode(frame):
                container.mux(pkt)
        for pkt in v_stream.encode():
            container.mux(pkt)
    return dest.read_bytes()


class FakeGoogleHttpTransport:
    def __init__(self, sample_video_bytes: bytes) -> None:
        self.sample_video_bytes = sample_video_bytes
        self.user_email = "parent@kimfamily.org"
        self.user_name = "Kim Parent"
        self.deleted_sessions: list[str] = []
        self.download_auth_headers: list[str] = []
        self.download_urls: list[str] = []
        self.in_flight_downloads = 0
        self.max_concurrent_downloads = 0
        self._lock = threading.Lock()
        self.poll_calls = 0

    async def request(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        form_data: dict[str, str] | None = None,
        timeout: float = 30.0,
    ) -> HttpResponse:
        if url.startswith("https://oauth2.googleapis.com/token"):
            return HttpResponse(
                status=200,
                headers={"content-type": "application/json"},
                body=json.dumps(
                    {
                        "access_token": "mock-oauth-access-token",
                        "refresh_token": "mock-refresh-token",
                        "expires_in": 3600,
                        "scope": "openid email profile https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
                    }
                ).encode("utf-8"),
            )
        if url.startswith("https://openidconnect.googleapis.com/v1/userinfo"):
            return HttpResponse(
                status=200,
                headers={"content-type": "application/json"},
                body=json.dumps(
                    {
                        "email": self.user_email,
                        "email_verified": True,
                        "name": self.user_name,
                        "picture": "",
                    }
                ).encode("utf-8"),
            )
        if method == "POST" and url == "https://photospicker.googleapis.com/v1/sessions":
            return HttpResponse(
                status=200,
                headers={"content-type": "application/json"},
                body=json.dumps(
                    {
                        "id": "picker-sess-123",
                        "pickerUri": "https://photos.google.com/picker/sess-123",
                        "pollingConfig": {"pollInterval": "1.5s", "timeoutIn": "600s"},
                        "mediaItemsSet": False,
                    }
                ).encode("utf-8"),
            )
        if method == "GET" and url == "https://photospicker.googleapis.com/v1/sessions/picker-sess-123":
            self.poll_calls += 1
            return HttpResponse(
                status=200,
                headers={"content-type": "application/json"},
                body=json.dumps(
                    {
                        "id": "picker-sess-123",
                        "mediaItemsSet": self.poll_calls >= 2,
                        "pollingConfig": {"pollInterval": "1.5s", "timeoutIn": "600s"},
                    }
                ).encode("utf-8"),
            )
        if method == "GET" and url.startswith("https://photospicker.googleapis.com/v1/mediaItems"):
            parsed = urllib.parse.urlparse(url)
            qs = urllib.parse.parse_qs(parsed.query)
            if "pageToken" not in qs:
                payload = {
                    "mediaItems": [
                        {
                            "id": "photo-ignore",
                            "type": "PHOTO",
                            "createTime": "2026-12-10T10:00:00Z",
                            "mediaFile": {
                                "baseUrl": "https://lh3.googleusercontent.com/photo1",
                                "mimeType": "image/jpeg",
                                "filename": "IMG_001.jpg",
                            },
                        },
                        {
                            "id": "vid-p2",
                            "type": "VIDEO",
                            "createTime": "2026-12-10T10:15:00Z",
                            "mediaFile": {
                                "baseUrl": "https://lh3.googleusercontent.com/vid2",
                                "mimeType": "video/mp4",
                                "filename": "P2_bout.mp4",
                            },
                        },
                    ],
                    "nextPageToken": "page-2",
                }
            else:
                payload = {
                    "mediaItems": [
                        {
                            "id": "vid-p1",
                            "type": "VIDEO",
                            "createTime": "2026-12-10T10:10:00Z",
                            "mediaFile": {
                                "baseUrl": "https://lh3.googleusercontent.com/vid1",
                                "mimeType": "video/mp4",
                                "filename": "P1_bout.mp4",
                            },
                        },
                        {
                            "id": "vid-p3",
                            "type": "VIDEO",
                            "createTime": "2026-12-10T10:20:00Z",
                            "mediaFile": {
                                "baseUrl": "https://lh3.googleusercontent.com/vid3",
                                "mimeType": "video/mp4",
                                "filename": "P3_bout.mp4",
                            },
                        },
                        {
                            "id": "vid-p4",
                            "type": "VIDEO",
                            "createTime": "2026-12-10T10:25:00Z",
                            "mediaFile": {
                                "baseUrl": "https://lh3.googleusercontent.com/vid4",
                                "mimeType": "video/mp4",
                                "filename": "P4_ot.mp4",
                            },
                        },
                    ]
                }
            return HttpResponse(
                status=200,
                headers={"content-type": "application/json"},
                body=json.dumps(payload).encode("utf-8"),
            )
        if method == "DELETE" and url.startswith("https://photospicker.googleapis.com/v1/sessions/"):
            session_id = url.rsplit("/", 1)[-1]
            self.deleted_sessions.append(session_id)
            return HttpResponse(status=200, headers={}, body=b"{}")

        return HttpResponse(status=404, headers={}, body=b"not found")

    async def stream_to_file(
        self,
        url: str,
        dest_path: Path,
        *,
        headers: dict[str, str] | None = None,
        timeout: float = 300.0,
    ) -> int:
        with self._lock:
            self.in_flight_downloads += 1
            if self.in_flight_downloads > self.max_concurrent_downloads:
                self.max_concurrent_downloads = self.in_flight_downloads
            self.download_urls.append(url)
            self.download_auth_headers.append((headers or {}).get("Authorization", ""))
        await asyncio.sleep(0.05)
        try:
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            dest_path.write_bytes(self.sample_video_bytes)
            return len(self.sample_video_bytes)
        finally:
            with self._lock:
                self.in_flight_downloads -= 1


class _FakeFilesApi:
    def __init__(self) -> None:
        self.uploaded_paths: list[str] = []
        self.deleted_names: list[str] = []
        self._counter = 0

    def upload(self, *, file: str) -> Any:
        self._counter += 1
        self.uploaded_paths.append(file)
        # Verify compressed clip metadata with PyAV
        with av.open(file) as container:
            v_stream = next(s for s in container.streams if s.type == "video")
            assert v_stream.height == 720, f"Expected 720p compressed clip, got {v_stream.height}"
        return SimpleNamespace(
            name=f"files/fake-{self._counter}",
            uri=f"https://generativelanguage.googleapis.com/v1/files/fake-{self._counter}",
            mime_type="video/mp4",
            state=SimpleNamespace(name="PROCESSING"),
        )

    def get(self, *, name: str) -> Any:
        return SimpleNamespace(
            name=name,
            uri=f"https://generativelanguage.googleapis.com/v1/{name}",
            mime_type="video/mp4",
            state=SimpleNamespace(name="ACTIVE"),
        )

    def delete(self, *, name: str) -> None:
        self.deleted_names.append(name)


class _FakeInteractionsApi:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.fail_next_bout_analysis = False

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        assert kwargs["model"] == "gemini-4-hydrogen"
        for forbidden_param in ("temperature", "top_p", "top_k"):
            assert forbidden_param not in kwargs, f"Deprecated param {forbidden_param} passed!"

        schema = kwargs["response_format"]["schema"]
        if schema == BOUT_ANALYSIS_JSON_SCHEMA:
            if self.fail_next_bout_analysis:
                self.fail_next_bout_analysis = False
                raise RuntimeError("Simulated transient Gemini outage")
            payload = {
                "bout_summary": "Rylie controlled middle priority early and adjusted away from high panic parries in P2.",
                "what_worked": [
                    "00:18 - Compact chest-height parry-riposte in defending half",
                    "01:05 - False counterattack AiP disrupting opponent's withdrawn-arm march",
                ],
                "tactical_mistakes": [
                    "00:42 - Predictable single-tempo rush off the line into opponent's step-in parry",
                ],
                "execution_errors": [
                    "01:30 - Right tactical call to pull short, but late finish collapsed into infighting",
                ],
                "opponent_adjustments": [
                    "Opponent switched to withdrawn-arm preparation in middle third during P2",
                ],
                "touches": [
                    {
                        "period": 1,
                        "timestamp": "00:18",
                        "score_before": "0-0",
                        "strip_zone": "own_half",
                        "phase": "defense_vs_march",
                        "result": "touch_for",
                        "error_type": "none",
                        "habit_tag": "positive_compact_parry_riposte",
                        "opp_tendency": "overcommitted_lunge",
                        "action_summary": "Compact 4 parry riposte to chest after clean two-step retreat.",
                        "needs_verification": False,
                    },
                    {
                        "period": 1,
                        "timestamp": "00:42",
                        "score_before": "1-0",
                        "strip_zone": "middle",
                        "phase": "off_the_line",
                        "result": "touch_against",
                        "error_type": "tactical",
                        "habit_tag": "predictable_tempo",
                        "opp_tendency": "middle_step_in",
                        "action_summary": "Single-tempo off-the-line rush caught cleanly by opponent parry-riposte.",
                        "needs_verification": False,
                    },
                    {
                        "period": 2,
                        "timestamp": "01:05",
                        "score_before": "1-1",
                        "strip_zone": "middle",
                        "phase": "counterattack_aip",
                        "result": "touch_for",
                        "error_type": "none",
                        "habit_tag": "positive_aip_disruption",
                        "opp_tendency": "withdrawn_arm_march",
                        "action_summary": "Attack-in-Preparation into opponent's withdrawn-arm march.",
                        "needs_verification": False,
                    },
                    {
                        "period": 2,
                        "timestamp": "01:30",
                        "score_before": "2-1",
                        "strip_zone": "opponent_warning_box",
                        "phase": "close_quarters",
                        "result": "touch_against",
                        "error_type": "execution",
                        "habit_tag": "collapsed_distance",
                        "opp_tendency": "duck_counter",
                        "action_summary": "Right march setup, but missed finish and collapsed into infighting; light obscured.",
                        "needs_verification": True,
                    },
                ],
            }
            return SimpleNamespace(output_text=json.dumps(payload))

        if schema == OPPONENT_DOSSIER_JSON_SCHEMA:
            payload = {
                "opponent_style_profile": "Left-handed counter-fighter who baits off-the-line rushes and marches with a withdrawn arm.",
                "evolution_and_adjustments": "Moved from flat parry-riposte in P1 to withdrawn-arm marching across the middle in P2.",
                "what_has_worked": [
                    "Compact chest-height parry-riposte vs overcommitted lunges (00:18)",
                    "False counterattack / AiP into withdrawn-arm march in middle third (01:05)",
                ],
                "traps_to_avoid": [
                    "Avoid predictable single-tempo off-the-line rushes",
                    "Do not collapse distance at the opponent's warning box",
                ],
                "rematch_game_plan": [
                    {
                        "cue_title": "Vary Tempo Off the Line",
                        "strip_zone": "middle",
                        "execution_detail": "Break first-step rhythm with check-step preparation before committing.",
                    },
                    {
                        "cue_title": "Disrupt Withdrawn Arm",
                        "strip_zone": "middle",
                        "execution_detail": "Threaten crisp AiP on her hand pull rather than retreating passively.",
                    },
                    {
                        "cue_title": "Finish From Full Lunge",
                        "strip_zone": "opponent_half",
                        "execution_detail": "Accelerate arm-first finish before closing into infighting distance.",
                    },
                ],
            }
            return SimpleNamespace(output_text=json.dumps(payload))

        if "bout_summary" in schema.get("properties", {}) and "touches" not in schema.get("properties", {}):
            payload = {
                "bout_summary": "Updated summary grounded in parent-corrected touch log.",
                "for_next_time": [
                    "Stay compact on defense: Hold chest-height parry-riposte in the defending half.",
                ],
                "what_worked": [
                    "00:18 - Compact chest-height parry-riposte",
                ],
                "tactical_mistakes": [
                    "00:42 - Predictable single-tempo rush off the line",
                ],
                "execution_errors": [
                    "01:30 - Late finish collapsed into infighting",
                ],
                "opponent_adjustments": [
                    "Opponent switched to withdrawn-arm march in P2",
                ],
            }
            return SimpleNamespace(output_text=json.dumps(payload))

        raise AssertionError(f"Unexpected schema passed to Gemini: {schema}")


class FakeGenaiClient:
    def __init__(self) -> None:
        self.files = _FakeFilesApi()
        self.interactions = _FakeInteractionsApi()


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class FencingAppEndToEndTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_dir = tempfile.TemporaryDirectory()
        tmp_path = Path(cls.tmp_dir.name)
        cls.sample_mp4_path = tmp_path / "sample_raw.mp4"
        cls.sample_mp4_bytes = make_synthetic_mp4(cls.sample_mp4_path)

        cls.settings = Settings(
            google_client_id="test-client-id",
            google_client_secret="test-client-secret",
            google_redirect_uri="http://127.0.0.1/api/auth/callback",
            allowed_emails={"parent@kimfamily.org"},
            gemini_api_key="test-gemini-key",
            gemini_model="gemini-4-hydrogen",
            gemini_video_fps=2.0,
            database_url=f"sqlite:///{tmp_path / 'test.db'}",
            database_path=tmp_path / "test.db",
            temp_storage_dir=tmp_path / "media",
            session_secret_key="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            default_fencers=["Rylie Kim", "Natalie Kim"],
            cookie_secure_override=False,
        )
        cls.repo = SQLiteFencingRepository(cls.settings.database_path)
        cls.http_transport = FakeGoogleHttpTransport(cls.sample_mp4_bytes)
        cls.genai_client = FakeGenaiClient()

        app = create_app(
            settings=cls.settings,
            repo=cls.repo,
            http_client=cls.http_transport,
            gemini_client=cls.genai_client,
        )
        app.state.gemini_service.file_poll_interval = 0.05

        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        cls.port = sock.getsockname()[1]
        sock.close()

        config = uvicorn.Config(app, host="127.0.0.1", port=cls.port, log_level="warning")
        cls.server = uvicorn.Server(config)
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()

        cls.base_url = f"http://127.0.0.1:{cls.port}"
        for _ in range(50):
            try:
                with urllib.request.urlopen(f"{cls.base_url}/api/health", timeout=1) as resp:
                    if resp.status == 200:
                        break
            except Exception:
                time.sleep(0.1)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.should_exit = True
        cls.thread.join(timeout=5)
        cls.tmp_dir.cleanup()

    def _new_opener(self) -> tuple[urllib.request.OpenerDirector, http.cookiejar.CookieJar]:
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(jar),
            _NoRedirectHandler(),
        )
        return opener, jar

    def _req(
        self,
        opener: urllib.request.OpenerDirector,
        method: str,
        path: str,
        json_body: Any = None,
    ) -> tuple[int, dict[str, str], bytes]:
        data = json.dumps(json_body).encode("utf-8") if json_body is not None else None
        headers = {"Content-Type": "application/json"} if json_body is not None else {}
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with opener.open(req, timeout=10) as resp:
                return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
        except urllib.error.HTTPError as err:
            return err.code, {k.lower(): v for k, v in err.headers.items()}, err.read()

    def _authenticate_opener(self, opener: urllib.request.OpenerDirector, email: str) -> tuple[int, str]:
        self.http_transport.user_email = email
        status, headers, _ = self._req(opener, "GET", "/api/auth/login")
        self.assertEqual(status, 302)
        loc = headers["location"]
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(loc).query)
        self.assertIn("openid", qs["scope"][0])
        self.assertIn("email", qs["scope"][0])
        self.assertIn("profile", qs["scope"][0])
        self.assertIn("https://www.googleapis.com/auth/photospicker.mediaitems.readonly", qs["scope"][0])
        state = qs["state"][0]
        cb_status, cb_headers, _ = self._req(
            opener,
            "GET",
            f"/api/auth/callback?code=auth-code-1&state={urllib.parse.quote(state)}",
        )
        return cb_status, cb_headers.get("location", "")

    def test_01_ffmpeg_command_profile(self) -> None:
        cmd = build_ffmpeg_command(Path("/tmp/in.mp4"), Path("/tmp/out.mp4"))
        self.assertEqual(
            cmd,
            [
                "ffmpeg",
                "-y",
                "-nostdin",
                "-i",
                "/tmp/in.mp4",
                "-vf",
                "scale=-2:720",
                "-r",
                "24",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "26",
                "-c:a",
                "aac",
                "-b:a",
                "64k",
                "-movflags",
                "+faststart",
                "/tmp/out.mp4",
            ],
        )

    def test_02_allowlist_blocks_unauthorized_user_with_403(self) -> None:
        opener, _ = self._new_opener()
        cb_status, cb_location = self._authenticate_opener(opener, "stranger@gmail.com")
        self.assertEqual(cb_status, 302)
        self.assertEqual(cb_location, "/forbidden")

        page_status, _, _ = self._req(opener, "GET", "/forbidden")
        self.assertEqual(page_status, 403)

        me_status, _, me_body = self._req(opener, "GET", "/api/auth/me")
        self.assertEqual(me_status, 403)
        self.assertIn("stranger@gmail.com", me_body.decode("utf-8"))

        bouts_status, _, _ = self._req(opener, "GET", "/api/bouts")
        self.assertEqual(bouts_status, 403)

    def test_03_full_picker_pipeline_retry_inline_edits_dashboard_and_dossier(self) -> None:
        opener, _ = self._new_opener()
        cb_status, cb_location = self._authenticate_opener(opener, "parent@kimfamily.org")
        self.assertEqual(cb_status, 302)
        self.assertEqual(cb_location, "/")

        me_status, _, me_body = self._req(opener, "GET", "/api/auth/me")
        self.assertEqual(me_status, 200)
        me_json = json.loads(me_body)
        self.assertEqual(me_json["email"], "parent@kimfamily.org")
        self.assertTrue(me_json["has_picker_scope"])

        # Seeded fencers from AGENTS.md
        f_status, _, f_body = self._req(opener, "GET", "/api/fencers")
        self.assertEqual(f_status, 200)
        fencer_names = [f["name"] for f in json.loads(f_body)["fencers"]]
        self.assertEqual(fencer_names, ["Rylie Kim", "Natalie Kim"])

        # Simulate transient Gemini failure on first attempt so we also test Retry without Picker!
        self.genai_client.interactions.fail_next_bout_analysis = True

        # 1. Start Picker session
        sess_status, _, sess_body = self._req(
            opener,
            "POST",
            "/api/picker/sessions",
            {
                "fencer_name": "Rylie Kim",
                "opponent_name": "Emma Chen",
                "opponent_handedness": "Left",
                "fencer_side": "Left",
                "visual_identifier": "shorter fencer, white socks",
                "tournament_event": "Dec SYC - T16",
                "final_score": "15-9; P1 5-4",
                "bout_date": "2026-12-10",
            },
        )
        self.assertEqual(sess_status, 200)
        sess_json = json.loads(sess_body)
        self.assertEqual(sess_json["sessionId"], "picker-sess-123")
        self.assertEqual(sess_json["pollIntervalMs"], 1500)

        # 2. First poll -> mediaItemsSet is false
        p1_status, _, p1_body = self._req(opener, "GET", "/api/picker/sessions/picker-sess-123")
        self.assertEqual(p1_status, 200)
        self.assertFalse(json.loads(p1_body)["mediaItemsSet"])

        # 3. Second poll -> mediaItemsSet is true, VIDEO items filtered & ordered, returns jobId immediately
        p2_status, _, p2_body = self._req(opener, "GET", "/api/picker/sessions/picker-sess-123")
        self.assertEqual(p2_status, 200)
        p2_json = json.loads(p2_body)
        self.assertTrue(p2_json["mediaItemsSet"])
        self.assertEqual(p2_json["clipCount"], 4)  # 4 videos, photo ignored
        job_id = p2_json["jobId"]

        # Wait for Stage 1 + Stage 2 initial failure
        job = None
        for _ in range(200):
            _, _, jobs_body = self._req(opener, "GET", "/api/jobs")
            jobs = json.loads(jobs_body)["jobs"]
            job = next(j for j in jobs if j["id"] == job_id)
            if job["status"] == "failed":
                break
            time.sleep(0.1)
        self.assertIsNotNone(job)
        self.assertEqual(job["status"], "failed")
        self.assertTrue(job["can_retry"])

        # Assert Stage 1 downloaded with =dv + Bearer header, max concurrency <= 3, and deleted Picker session
        self.assertEqual(len(self.http_transport.download_urls), 4)
        self.assertTrue(all(u.endswith("=dv") for u in self.http_transport.download_urls))
        self.assertTrue(all(h == "Bearer mock-oauth-access-token" for h in self.http_transport.download_auth_headers))
        self.assertLessEqual(self.http_transport.max_concurrent_downloads, 3)
        self.assertIn("picker-sess-123", self.http_transport.deleted_sessions)

        # Verify Gemini remote files were deleted even on failure
        self.assertEqual(len(self.genai_client.files.deleted_names), 4)

        # 4. Retry failed job (must work using local raw files without Picker!)
        retry_status, _, _ = self._req(opener, "POST", f"/api/jobs/{job_id}/retry")
        self.assertEqual(retry_status, 200)

        for _ in range(200):
            _, _, jobs_body = self._req(opener, "GET", "/api/jobs")
            jobs = json.loads(jobs_body)["jobs"]
            job = next(j for j in jobs if j["id"] == job_id)
            if job["status"] == "complete":
                break
            time.sleep(0.1)
        self.assertEqual(job["status"], "complete")
        bout_id = job["bout_id"]
        opponent_id = job["opponent_id"]
        self.assertIsNotNone(bout_id)
        self.assertIsNotNone(opponent_id)

        # Verify temp job directory cleaned up after completion
        self.assertFalse((self.settings.temp_storage_dir / job_id).exists())

        # Verify Gemini uploaded clips in chronological order (P1, P2, P3, P4)
        second_run_paths = [Path(p).name for p in self.genai_client.files.uploaded_paths[-4:]]
        self.assertEqual(
            second_run_paths,
            ["01_P1_bout_720p.mp4", "02_P2_bout_720p.mp4", "03_P3_bout_720p.mp4", "04_P4_ot_720p.mp4"],
        )

        # 5. Bout Library & Inline Touch Editing
        b_status, _, b_body = self._req(opener, "GET", f"/api/bouts?fencer=Rylie%20Kim&needs_verification=true")
        self.assertEqual(b_status, 200)
        self.assertEqual(len(json.loads(b_body)["bouts"]), 1)

        detail_status, _, detail_body = self._req(opener, "GET", f"/api/bouts/{bout_id}")
        self.assertEqual(detail_status, 200)
        bout_detail = json.loads(detail_body)["bout"]
        self.assertEqual(len(bout_detail["touches"]), 4)
        flagged_touch = bout_detail["touches"][3]
        self.assertTrue(flagged_touch["needs_verification"])

        # Inline edit flagged touch
        patch_status, _, patch_body = self._req(
            opener,
            "PATCH",
            f"/api/bouts/{bout_id}/touches/{flagged_touch['id']}",
            {
                "result": "touch_for",
                "habit_tag": "positive_distance_pull",
                "error_type": "none",
                "action_summary": "Verified: Rylie scored clean pull-short counter.",
                "needs_verification": False,
            },
        )
        self.assertEqual(patch_status, 200)
        patched = json.loads(patch_body)["touch"]
        self.assertEqual(patched["result"], "touch_for")
        self.assertFalse(patched["needs_verification"])

        # Re-synthesize Opponent Dossier after inline edits
        resync_status, _, resync_body = self._req(
            opener,
            "POST",
            f"/api/bouts/{bout_id}/resynthesize-dossier",
        )
        self.assertEqual(resync_status, 200)
        card = json.loads(resync_body)["scouting_card"]
        self.assertEqual(card["opponent"]["name"], "Emma Chen")
        self.assertEqual(card["opponent"]["record_label"], "1-0")
        self.assertEqual(len(card["dossier"]["rematch_game_plan"]), 3)

        # Search opponent directory & fetch scouting card
        opp_status, _, opp_body = self._req(opener, "GET", "/api/opponents?q=Emma")
        self.assertEqual(opp_status, 200)
        opps = json.loads(opp_body)["opponents"]
        self.assertEqual(len(opps), 1)
        self.assertTrue(opps[0]["has_dossier"])

        card_status, _, card_body = self._req(opener, "GET", f"/api/opponents/{opponent_id}")
        self.assertEqual(card_status, 200)
        fetched_card = json.loads(card_body)
        self.assertEqual(len(fetched_card["bouts"]), 1)
        self.assertTrue(len(fetched_card["top_tendencies"]) >= 1)

        # 6. Habit & Trend Dashboard checks across timeframes
        for tf in ("30d", "90d", "season", "all"):
            d_status, _, d_body = self._req(
                opener,
                "GET",
                f"/api/dashboard?fencer=Rylie%20Kim&timeframe={tf}",
            )
            self.assertEqual(d_status, 200)
            dash = json.loads(d_body)
            self.assertEqual(dash["summary"]["bouts_count"], 1)
            self.assertEqual(len(dash["strip_zones"]), 5)
            self.assertEqual(dash["habit_errors"][0]["habit_tag"], "predictable_tempo")
            self.assertEqual(dash["error_type_totals"]["tactical"], 1)

    def test_04_local_upload_create_fencer_and_opponent_resynthesize(self) -> None:
        opener, _ = self._new_opener()
        cb_status, _ = self._authenticate_opener(opener, "parent@kimfamily.org")
        self.assertEqual(cb_status, 302)

        # Create a custom fencer
        cf_status, _, cf_body = self._req(
            opener,
            "POST",
            "/api/fencers",
            {"name": "Natalie Kim", "handedness": "Right"},
        )
        self.assertEqual(cf_status, 201)
        self.assertEqual(json.loads(cf_body)["fencer"]["name"], "Natalie Kim")

        # Direct multipart video upload
        boundary = "----KimFencingBoundary789"
        fields = {
            "fencer_name": "Natalie Kim",
            "opponent_name": "Sophia Patel",
            "opponent_handedness": "Right",
            "fencer_side": "Right",
            "tournament_event": "Jan NAC - DE32",
            "final_score": "15-11",
            "bout_date": "2026-12-12",
        }
        parts: list[bytes] = []
        for k, v in fields.items():
            parts.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode("utf-8")
            )
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"bout.mp4\"\r\n"
            f"Content-Type: video/mp4\r\n\r\n".encode("utf-8")
            + self.sample_mp4_bytes
            + b"\r\n"
        )
        parts.append(f"--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(parts)

        req = urllib.request.Request(
            f"{self.base_url}/api/jobs/upload",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            method="POST",
        )
        with opener.open(req, timeout=10) as resp:
            self.assertEqual(resp.status, 200)
            upload_json = json.loads(resp.read())
        job_id = upload_json["jobId"]

        job = None
        for _ in range(200):
            _, _, jobs_body = self._req(opener, "GET", "/api/jobs")
            job = next(j for j in json.loads(jobs_body)["jobs"] if j["id"] == job_id)
            if job["status"] == "complete":
                break
            time.sleep(0.1)
        self.assertIsNotNone(job)
        self.assertEqual(job["status"], "complete")

        # Re-synthesize directly by opponent ID
        rs_status, _, rs_body = self._req(
            opener,
            "POST",
            f"/api/opponents/{job['opponent_id']}/resynthesize",
        )
        self.assertEqual(rs_status, 200)
        self.assertEqual(json.loads(rs_body)["scouting_card"]["opponent"]["name"], "Sophia Patel")

        # Logout clears access
        lo_status, _, _ = self._req(opener, "POST", "/api/auth/logout")
        self.assertEqual(lo_status, 200)
        unauth_status, _, _ = self._req(opener, "GET", "/api/auth/me")
        self.assertEqual(unauth_status, 401)

    def test_05_gcs_sqlite_sync_restores_and_persists(self) -> None:
        from backend.db.gcs_sync import GcsSqliteSync
        from backend.db.repository import SQLiteFencingRepository

        class _FakeBlob:
            def __init__(self, store: dict[str, bytes], key: str) -> None:
                self._store = store
                self._key = key

            def exists(self) -> bool:
                return self._key in self._store

            def upload_from_filename(self, filename: str, content_type: str = "") -> None:
                self._store[self._key] = Path(filename).read_bytes()

            def download_to_filename(self, filename: str) -> None:
                Path(filename).write_bytes(self._store[self._key])

            def open(self, mode: str = "wb", content_type: str = "", chunk_size: int = 0) -> Any:
                import io

                store = self._store
                key = self._key

                class _FakeBlobWriter(io.BytesIO):
                    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
                        if exc_type is None:
                            store[key] = self.getvalue()
                        super().__exit__(exc_type, exc, tb)

                return _FakeBlobWriter()

        class _FakeBucket:
            def __init__(self, store: dict[str, bytes]) -> None:
                self._store = store

            def blob(self, name: str) -> _FakeBlob:
                return _FakeBlob(self._store, name)

        class _FakeGcsClient:
            def __init__(self) -> None:
                self.store: dict[str, bytes] = {}

            def bucket(self, _name: str) -> _FakeBucket:
                return _FakeBucket(self.store)

        fake_client = _FakeGcsClient()
        with tempfile.TemporaryDirectory() as tmp:
            db1 = Path(tmp) / "container1.db"
            sync1 = GcsSqliteSync(
                db_path=db1,
                bucket_name="kimfencing-videos-data",
                object_name="db/kimfencing.db",
                client=fake_client,
            )
            self.assertFalse(sync1.download_if_exists())
            repo1 = SQLiteFencingRepository(db1, on_write=sync1.upload_snapshot)
            repo1.init_db()
            repo1.get_or_create_opponent("Claire Zhu", "Left")
            self.assertIn("db/kimfencing.db", fake_client.store)

            # Verify zero-/tmp direct streaming writer to GCS
            gcs_uri, writer_factory = sync1.clip_uri_and_writer_factory("job-123", "01_bout.mp4")
            self.assertEqual(gcs_uri, "gs://kimfencing-videos-data/tmp_clips/job-123/01_bout.mp4")
            with writer_factory() as fh:
                fh.write(b"fake-video-chunk-1")
                fh.write(b"fake-video-chunk-2")
            self.assertEqual(
                fake_client.store["tmp_clips/job-123/01_bout.mp4"],
                b"fake-video-chunk-1fake-video-chunk-2",
            )

            # Simulate a fresh Cloud Run container restoring from GCS
            db2 = Path(tmp) / "container2.db"
            sync2 = GcsSqliteSync(
                db_path=db2,
                bucket_name="kimfencing-videos-data",
                object_name="db/kimfencing.db",
                client=fake_client,
            )
            self.assertTrue(sync2.download_if_exists())
            repo2 = SQLiteFencingRepository(db2)
            opps = repo2.list_opponents()
            self.assertEqual(len(opps), 1)
            self.assertEqual(opps[0]["name"], "Claire Zhu")
            self.assertEqual(opps[0]["handedness"], "Left")

    def test_06_recency_rank_cleanup_and_per_fencer_scouting_reports(self) -> None:
        import sqlite3
        from backend.schemas import OpponentDossierOutput, RematchCueItem

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "legacy.db"
            # Seed a legacy database with old single-per-opponent opponent_dossiers table and recency_rank prose
            conn = sqlite3.connect(str(db_path))
            conn.executescript(
                """
                CREATE TABLE opponents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    handedness TEXT NOT NULL DEFAULT 'Right',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE opponent_dossiers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    opponent_id INTEGER NOT NULL UNIQUE REFERENCES opponents(id) ON DELETE CASCADE,
                    opponent_style_profile TEXT NOT NULL,
                    evolution_and_adjustments TEXT NOT NULL,
                    what_has_worked_json TEXT NOT NULL,
                    traps_to_avoid_json TEXT NOT NULL,
                    rematch_game_plan_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE bouts (
                    id TEXT PRIMARY KEY,
                    job_id TEXT,
                    fencer_name TEXT NOT NULL,
                    opponent_id INTEGER NOT NULL,
                    opponent_name TEXT NOT NULL,
                    opponent_handedness TEXT NOT NULL,
                    fencer_side TEXT NOT NULL,
                    visual_identifier TEXT,
                    tournament_event TEXT NOT NULL,
                    final_score TEXT,
                    bout_date TEXT NOT NULL,
                    clip_filenames_json TEXT NOT NULL DEFAULT '[]',
                    bout_summary TEXT NOT NULL,
                    what_worked_json TEXT NOT NULL,
                    tactical_mistakes_json TEXT NOT NULL,
                    execution_errors_json TEXT NOT NULL,
                    opponent_adjustments_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO opponents (id, name, handedness, created_at, updated_at)
                VALUES (1, 'Summer Chen', 'Right', '2026-12-01T00:00:00Z', '2026-12-18T00:00:00Z');
                INSERT INTO bouts (
                    id, fencer_name, opponent_id, opponent_name, opponent_handedness, fencer_side,
                    tournament_event, final_score, bout_date, bout_summary, what_worked_json,
                    tactical_mistakes_json, execution_errors_json, opponent_adjustments_json,
                    created_at, updated_at
                ) VALUES (
                    'b1', 'Rylie Kim', 1, 'Summer Chen', 'Right', 'Auto',
                    'Austin SYC', '15-11', '2026-12-18', 'Solid win', '[]', '[]', '[]', '[]',
                    '2026-12-18T00:00:00Z', '2026-12-18T00:00:00Z'
                );
                INSERT INTO opponent_dossiers (
                    opponent_id, opponent_style_profile, evolution_and_adjustments,
                    what_has_worked_json, traps_to_avoid_json, rematch_game_plan_json, updated_at
                ) VALUES (
                    1,
                    'Aggressive marcher.',
                    'From her earlier September 27, 2026 Vegas SYC bout (recency_rank 2) to her most recent December 18, 2026 Austin SYC bout (recency_rank 1), she added more parry 4.',
                    '["Parry 6 riposte (recency_rank 1)"]',
                    '[]',
                    '[]',
                    '2026-12-18T00:00:00Z'
                );
                """
            )
            conn.commit()
            conn.close()

            repo = SQLiteFencingRepository(db_path)
            repo.init_db()

            # Existing dossier should be migrated to Rylie Kim and stripped of recency_rank
            rylie_card = repo.get_opponent_scouting_card(1, fencer_name="Rylie Kim")
            assert rylie_card is not None and rylie_card["dossier"] is not None
            self.assertEqual(rylie_card["opponent"]["fencer_name"], "Rylie Kim")
            self.assertNotIn("recency_rank", rylie_card["dossier"]["evolution_and_adjustments"])
            self.assertEqual(
                rylie_card["dossier"]["evolution_and_adjustments"],
                "From her earlier September 27, 2026 Vegas SYC bout to her most recent December 18, 2026 Austin SYC bout, she added more parry 4.",
            )
            self.assertEqual(rylie_card["dossier"]["what_has_worked"], ["Parry 6 riposte"])

            # Upsert a second scouting report for Natalie Kim against the same opponent
            repo.upsert_opponent_dossier(
                1,
                OpponentDossierOutput(
                    opponent_style_profile="More defensive against Natalie.",
                    evolution_and_adjustments="Plays deeper distance against Natalie.",
                    what_has_worked=["Beat-attack into high line"],
                    traps_to_avoid=["Collapsing into infighting"],
                    rematch_game_plan=[
                        RematchCueItem(
                            cue_title="Beat-attack in middle",
                            strip_zone="middle",
                            execution_detail="Take blade in 4 and finish cleanly.",
                        )
                    ],
                ),
                fencer_name="Natalie Kim",
            )

            # list_opponents stays unique (1 opponent), while list_scouting_reports returns 2 (or 1 when filtered)
            self.assertEqual(len(repo.list_opponents()), 1)
            self.assertEqual(len(repo.list_scouting_reports()), 2)
            self.assertEqual(len(repo.list_scouting_reports(fencer_name="Rylie Kim")), 1)
            self.assertEqual(len(repo.list_scouting_reports(fencer_name="Natalie Kim")), 1)
            natalie_card = repo.get_opponent_scouting_card(1, fencer_name="Natalie Kim")
            assert natalie_card is not None and natalie_card["dossier"] is not None
            self.assertEqual(
                natalie_card["opponent"]["available_fencers"],
                ["Natalie Kim", "Rylie Kim"],
            )
            self.assertEqual(
                natalie_card["dossier"]["opponent_style_profile"],
                "More defensive against Natalie.",
            )

    def test_filmer_audio_cues_and_rematch_context_prompting(self):
        from backend.services.gemini_service import GeminiFencingService

        svc = GeminiFencingService(SimpleNamespace())  # type: ignore[arg-type]
        prompt = svc.build_bout_system_prompt(
            metadata={
                "fencer_name": "Rylie Kim",
                "opponent_name": "Claire Zhu",
                "opponent_handedness": "Left",
                "fencer_side": "Auto",
                "final_score": "15-12",
            }
        )
        self.assertIn("FILMER AUDIO CUES (GROUND TRUTH)", prompt)
        self.assertIn("Period 2, 4 to 2", prompt)
        self.assertIn("Point Rylie, 3-2", prompt)
        self.assertIn("Point on the left", prompt)
        self.assertIn("No touch, yellow card", prompt)
        self.assertIn("Off the back line", prompt)

        self.assertEqual(GeminiFencingService.format_rematch_context(None, "Claire Zhu"), "")
        self.assertEqual(
            GeminiFencingService.format_rematch_context(
                {"opponent_style_profile": "", "rematch_game_plan": [], "traps_to_avoid": []},
                "Claire Zhu",
            ),
            "",
        )

        rematch_block = GeminiFencingService.format_rematch_context(
            {
                "opponent_style_profile": "Patient left-handed marcher who draws high parries.",
                "rematch_game_plan": [
                    {
                        "cue_title": "Disrupt middle march",
                        "strip_zone": "middle",
                        "execution_detail": "Show false counterattack at 2m then finish.",
                    },
                    {
                        "cue_title": "Stay compact in 6",
                        "strip_zone": "own_half",
                        "execution_detail": "Keep hand chest-height.",
                    },
                ],
                "traps_to_avoid": ["High panic parries", "Single-tempo rushes off the line"],
            },
            "Claire Zhu",
        )
        self.assertIn("REMATCH CONTEXT (PRIOR SCOUTING REPORT vs. Claire Zhu):", rematch_block)
        self.assertIn("Disrupt middle march: Show false counterattack at 2m then finish.", rematch_block)
        self.assertIn("High panic parries | Single-tempo rushes off the line", rematch_block)
        self.assertNotIn("cue_title", rematch_block)

    def test_get_opponent_by_name_is_read_only_and_case_insensitive(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = SQLiteFencingRepository(Path(tmp) / "opponents.db")
            repo.init_db()
            self.assertIsNone(repo.get_opponent_by_name("Brand New Opponent"))
            self.assertEqual(len(repo.list_opponents()), 0)

            created = repo.get_or_create_opponent("Claire Zhu", "Left")
            found = repo.get_opponent_by_name("  claire   zhu ")
            assert found is not None
            self.assertEqual(found["id"], created["id"])
            self.assertEqual(found["handedness"], "Left")

    def test_fencer_notes_storage_and_google_docs_parsing(self):
        import io
        import zipfile
        from backend.services.google_docs_service import (
            compute_notes_hash,
            extract_google_doc_id,
            extract_plain_text_from_doc_json,
            extract_text_from_docx_bytes,
        )

        # Google Doc URL parsing
        self.assertEqual(
            extract_google_doc_id(
                "https://docs.google.com/document/d/1-i4glXWd-f4TMTUaPRQ7pnKPHSMWIDJQeTF1ndlPJx8/edit?tab=t.0"
            ),
            "1-i4glXWd-f4TMTUaPRQ7pnKPHSMWIDJQeTF1ndlPJx8",
        )
        self.assertEqual(
            extract_google_doc_id("139S9TT-Iqck0qkeJri0tMkC9qEpHBjG_JOqml-M_ftA"),
            "139S9TT-Iqck0qkeJri0tMkC9qEpHBjG_JOqml-M_ftA",
        )
        self.assertIsNone(extract_google_doc_id("not-a-doc"))

        # Multi-tab Google Docs JSON extraction
        doc_json = {
            "title": "Rylie's Fencing Notes",
            "tabs": [
                {
                    "tabProperties": {"title": "Tab 1"},
                    "documentTab": {
                        "body": {
                            "content": [
                                {
                                    "paragraph": {
                                        "elements": [
                                            {"textRun": {"content": "Keep parry 4 compact at chest height.\n"}}
                                        ]
                                    }
                                },
                                {
                                    "paragraph": {
                                        "elements": [
                                            {"textRun": {"content": "Accelerate lunge from full distance.\n"}}
                                        ]
                                    }
                                },
                            ]
                        }
                    },
                }
            ],
        }
        plain = extract_plain_text_from_doc_json(doc_json)
        self.assertIn("Keep parry 4 compact at chest height.", plain)
        self.assertIn("Accelerate lunge from full distance.", plain)
        self.assertEqual(compute_notes_hash(plain), compute_notes_hash(plain + "   \n"))

        # DOCX stdlib extraction
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr(
                "word/document.xml",
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                "<w:body><w:p><w:r><w:t>Lesson takeaway: stay low on retreat</w:t></w:r></w:p></w:body>"
                "</w:document>",
            )
        self.assertEqual(extract_text_from_docx_bytes(buf.getvalue()), "Lesson takeaway: stay low on retreat")

        # SQLite default Google Docs seeding + fencer_notes CRUD
        with tempfile.TemporaryDirectory() as tmp:
            repo = SQLiteFencingRepository(Path(tmp) / "fencer_notes.db")
            repo.init_db()
            natalie = repo.get_fencer_by_name("Natalie Kim")
            rylie = repo.get_fencer_by_name("Rylie Kim")
            assert natalie is not None and rylie is not None
            self.assertIn("1-i4glXWd-f4TMTUaPRQ7pnKPHSMWIDJQeTF1ndlPJx8", natalie["notes_doc_url"])
            self.assertIn("139S9TT-Iqck0qkeJri0tMkC9qEpHBjG_JOqml-M_ftA", rylie["notes_doc_url"])

            note = repo.add_fencer_note(
                rylie["id"],
                source_type="photo",
                source_label="lesson_notebook.jpg",
                extracted_notes="- Keep elbow tucked on parry 6\n- Finish cleanly from lunge distance",
            )
            notes = repo.list_fencer_notes(rylie["id"])
            self.assertEqual(len(notes), 1)
            self.assertEqual(notes[0]["id"], note["id"])

            updated = repo.update_fencer(
                rylie["id"],
                {"development_profile": "- Strength: explosive off-the-line\n- Priority: compact chest parries"},
            )
            assert updated is not None
            self.assertIn("compact chest parries", updated["development_profile"])

            self.assertTrue(repo.delete_fencer_note(rylie["id"], note["id"]))
            self.assertEqual(len(repo.list_fencer_notes(rylie["id"])), 0)

        # Exercise fetch_google_doc_text against real HttpResponse (uses .status)
        from backend.services.google_docs_service import GoogleDocsError, fetch_google_doc_text

        class _StubHttp:
            def __init__(self, status: int, body: bytes):
                self._resp = HttpResponse(status=status, body=body, headers={})

            async def request(self, *_args: Any, **_kwargs: Any) -> HttpResponse:
                return self._resp

            async def stream_to_file(self, *_args: Any, **_kwargs: Any) -> int:
                return 0

        title, text = asyncio.run(
            fetch_google_doc_text(
                access_token="tok",
                doc_url_or_id="https://docs.google.com/document/d/139S9TT-Iqck0qkeJri0tMkC9qEpHBjG_JOqml-M_ftA/edit",
                http_client=_StubHttp(200, json.dumps(doc_json).encode("utf-8")),
            )
        )
        self.assertEqual(title, "Rylie's Fencing Notes")
        self.assertIn("Keep parry 4 compact at chest height.", text)

        with self.assertRaises(GoogleDocsError) as ctx:
            asyncio.run(
                fetch_google_doc_text(
                    access_token="tok",
                    doc_url_or_id="139S9TT-Iqck0qkeJri0tMkC9qEpHBjG_JOqml-M_ftA",
                    http_client=_StubHttp(403, b'{"error": {"message": "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}}'),
                )
            )
        self.assertTrue(ctx.exception.reauth_required)

        # Incremental diff extraction & single living google_doc note upsert + dedupe
        from backend.services.google_docs_service import extract_incremental_doc_changes

        prev_doc = "Dec 1: Keep parry 4 compact.\nDec 2: Accelerate lunge."
        next_doc = prev_doc + "\nDec 30: Show false counterattack in middle third."
        self.assertEqual(extract_incremental_doc_changes(prev_doc, prev_doc), "")
        self.assertEqual(
            extract_incremental_doc_changes(prev_doc, next_doc),
            "Dec 30: Show false counterattack in middle third.",
        )

        with tempfile.TemporaryDirectory() as tmp:
            repo = SQLiteFencingRepository(Path(tmp) / "dedupe.db")
            repo.init_db()
            rylie = repo.get_fencer_by_name("Rylie Kim")
            assert rylie is not None
            # Simulate two legacy duplicate google_doc rows, then verify init_db deduplicates to 1
            repo.add_fencer_note(rylie["id"], source_type="google_doc", source_label="Rylie's Notes", extracted_notes="old")
            repo.add_fencer_note(rylie["id"], source_type="google_doc", source_label="Rylie's Notes", extracted_notes="newer")
            self.assertEqual(len(repo.list_fencer_notes(rylie["id"])), 2)
            repo.init_db()
            after_dedupe = repo.list_fencer_notes(rylie["id"])
            self.assertEqual(len(after_dedupe), 1)
            self.assertEqual(after_dedupe[0]["extracted_notes"], "newer")

            # Subsequent upserts update in place without incrementing count
            upserted = repo.upsert_fencer_google_doc_note(
                rylie["id"],
                source_label="Rylie's Notes",
                extracted_notes="newest incremental update",
            )
            after_upsert = repo.list_fencer_notes(rylie["id"])
            self.assertEqual(len(after_upsert), 1)
            self.assertEqual(after_upsert[0]["id"], after_dedupe[0]["id"])
            self.assertEqual(upserted["extracted_notes"], "newest incremental update")


if __name__ == "__main__":
    unittest.main()
