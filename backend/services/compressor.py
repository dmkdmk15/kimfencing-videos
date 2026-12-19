from __future__ import annotations

import asyncio
import shutil
from pathlib import Path
from typing import Optional


def build_ffmpeg_command(input_path: Path, output_path: Path) -> list[str]:
    """Exact Standard Compression Profile required by AGENTS.md."""
    return [
        "ffmpeg",
        "-y",
        "-nostdin",
        "-i",
        str(input_path),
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
        str(output_path),
    ]


def _compute_720p_dimensions(width: int, height: int) -> tuple[int, int]:
    if height <= 0 or width <= 0:
        return 1280, 720
    target_h = 720
    scaled_w = round(width * (target_h / height))
    if scaled_w % 2 != 0:
        scaled_w += 1
    return max(2, scaled_w), target_h


def _pyav_transcode_sync(input_path: Path, output_path: Path) -> None:
    """Offline fallback using PyAV (libx264 + aac) when system ffmpeg binary is unavailable."""
    import av  # type: ignore

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with av.open(str(input_path), mode="r") as in_container:
        in_v = next((s for s in in_container.streams if s.type == "video"), None)
        if in_v is None:
            raise RuntimeError(f"No video stream found in {input_path.name}")
        in_a = next((s for s in in_container.streams if s.type == "audio"), None)

        out_w, out_h = _compute_720p_dimensions(in_v.width, in_v.height)
        with av.open(str(output_path), mode="w", format="mp4", options={"movflags": "+faststart"}) as out_container:
            out_v = out_container.add_stream("libx264", rate=24)
            out_v.width = out_w
            out_v.height = out_h
            out_v.pix_fmt = "yuv420p"
            out_v.options = {"preset": "fast", "crf": "26"}

            out_a = None
            resampler = None
            if in_a is not None:
                sample_rate = in_a.rate or 44100
                out_a = out_container.add_stream("aac", rate=sample_rate)
                out_a.bit_rate = 64000
                resampler = av.AudioResampler(format="fltp", layout="stereo", rate=sample_rate)

            streams_to_demux = [in_v] + ([in_a] if in_a is not None else [])
            next_pts = 0
            for packet in in_container.demux(streams_to_demux):
                if packet.stream.type == "video":
                    for frame in packet.decode():
                        reformatted = frame.reformat(width=out_w, height=out_h, format="yuv420p")
                        reformatted.pts = next_pts
                        next_pts += 1
                        for out_pkt in out_v.encode(reformatted):
                            out_container.mux(out_pkt)
                elif packet.stream.type == "audio" and out_a is not None and resampler is not None:
                    for frame in packet.decode():
                        for resampled_frame in resampler.resample(frame):
                            resampled_frame.pts = None
                            for out_pkt in out_a.encode(resampled_frame):
                                out_container.mux(out_pkt)

            for out_pkt in out_v.encode():
                out_container.mux(out_pkt)
            if out_a is not None:
                for out_pkt in out_a.encode():
                    out_container.mux(out_pkt)


async def compress_video_clip(
    input_path: Path,
    output_path: Path,
    *,
    ffmpeg_binary: Optional[str] = None,
) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg_exe = ffmpeg_binary or shutil.which("ffmpeg")
    if ffmpeg_exe:
        cmd = build_ffmpeg_command(input_path, output_path)
        cmd[0] = ffmpeg_exe
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await proc.communicate()
        if proc.returncode != 0:
            err_tail = stderr.decode("utf-8", errors="replace")[-1000:]
            raise RuntimeError(f"ffmpeg compression failed (exit {proc.returncode}): {err_tail}")
        if not output_path.is_file() or output_path.stat().st_size == 0:
            raise RuntimeError("ffmpeg completed but output video file is missing or empty.")
        return output_path

    # Fallback only when system ffmpeg binary is absent (e.g. offline test VM without apt access)
    try:
        await asyncio.to_thread(_pyav_transcode_sync, input_path, output_path)
    except ImportError as exc:
        raise RuntimeError("ffmpeg binary is not installed in PATH and PyAV fallback is unavailable.") from exc

    if not output_path.is_file() or output_path.stat().st_size == 0:
        raise RuntimeError("Compressed video output file is missing or empty.")
    return output_path
