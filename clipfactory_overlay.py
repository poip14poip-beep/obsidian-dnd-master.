"""ClipFactory ad overlay.

Composites a separate MP4 over a finished clip. Only source audio (input 0)
is mapped; the advertising video's audio is never copied into the output.
"""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path


def _probe(path: str) -> dict:
    run = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height,pix_fmt", "-of", "json", path],
        check=True, capture_output=True, text=True,
    )
    streams = json.loads(run.stdout).get("streams") or []
    if not streams:
        raise RuntimeError(f"No video stream in {path}")
    return streams[0]


def _has_alpha(pix_fmt: str) -> bool:
    fmt = (pix_fmt or "").lower()
    return any(token in fmt for token in ("yuva", "rgba", "argb", "bgra", "abgr", "gbrap", "ya8", "ya16"))


def _green_ratio(path: str) -> float:
    # One small sample frame; no full-file decode and no external AI call.
    run = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-frames:v", "1",
         "-vf", "scale=64:64", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
        check=True, capture_output=True,
    )
    data = run.stdout
    if len(data) < 64 * 64 * 3:
        return 0.0
    import numpy as np
    rgb = np.frombuffer(data[:64 * 64 * 3], dtype=np.uint8).reshape((64 * 64, 3)).astype("int16")
    red, green, blue = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    return float(((green > 70) & (green > red * 1.25) & (green > blue * 1.20)).mean())


def _mode(path: str, requested: str) -> str:
    if requested != "auto":
        return requested
    if _has_alpha(_probe(path).get("pix_fmt", "")):
        return "alpha"
    try:
        if _green_ratio(path) >= 0.14:
            return "chromakey"
    except Exception:
        pass
    return "opaque"


def apply_overlay(output_path: str, ad_path: str, *, mode="auto",
                  position="bottom-right", scale=0.32, delay=0,
                  chroma_tolerance=18) -> str:
    if not os.path.isfile(output_path) or not os.path.isfile(ad_path):
        raise FileNotFoundError("Source clip or ad overlay file is missing")
    src, ad = _probe(output_path), _probe(ad_path)
    sw, sh = int(src["width"]), int(src["height"])
    aw, ah = int(ad["width"]), int(ad["height"])
    if min(sw, sh, aw, ah) < 2:
        raise RuntimeError("Invalid source/ad video dimensions")

    scale = min(max(float(scale), 0.10), 0.95)
    if position == "bottom":
        scale = max(scale, 0.90)
    ow = max(2, int(sw * scale) // 2 * 2)
    aspect = ah / aw
    oh = max(2, int(ow * aspect) // 2 * 2)
    if oh > int(sh * 0.72):
        oh = max(2, int(sh * 0.72) // 2 * 2)
        ow = max(2, int(oh / aspect) // 2 * 2)

    margin = max(12, int(min(sw, sh) * 0.018))
    x = {
        "bottom-right": f"W-w-{margin}", "top-right": f"W-w-{margin}",
        "bottom-left": str(margin), "top-left": str(margin),
        "center": "(W-w)/2", "bottom": "(W-w)/2",
    }.get(position, f"W-w-{margin}")
    y = {
        "bottom-right": f"H-h-{margin}", "bottom-left": f"H-h-{margin}",
        "top-right": str(margin), "top-left": str(margin),
        "center": "(H-h)/2", "bottom": f"H-h-{margin}",
    }.get(position, f"H-h-{margin}")

    chosen = _mode(ad_path, mode)
    prep = f"[1:v]scale={ow}:{oh}:force_original_aspect_ratio=decrease"
    if chosen == "chromakey":
        similarity = min(0.45, max(0.03, float(chroma_tolerance) / 100.0))
        prep += f",chromakey=0x00FF00:{similarity:.3f}:0.06"
    prep += ",format=rgba[ad];"
    graph = prep + f"[0:v][ad]overlay=x='{x}':y='{y}':eof_action=repeat:enable='gte(t,{max(0.0, float(delay)):.3f})'[vout]"

    output = str(Path(output_path))
    fd, temp_path = tempfile.mkstemp(prefix=".clipfactory-overlay-", suffix=".mp4", dir=str(Path(output).parent))
    os.close(fd)
    try:
        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
            "-i", output, "-stream_loop", "-1", "-i", ad_path,
            "-filter_complex", graph, "-map", "[vout]", "-map", "0:a?",
            "-map_metadata", "0", "-c:v", "libx264", "-preset", "veryfast",
            "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy",
            "-movflags", "+faststart", "-shortest", temp_path,
        ]
        subprocess.run(cmd, check=True, capture_output=True, text=True)
        if os.path.getsize(temp_path) <= 1024:
            raise RuntimeError("FFmpeg created an empty ad-composited clip")
        os.replace(temp_path, output)
        print(f"[clipfactory-ad] applied mode={chosen} position={position} ad_audio=ignored")
        return output
    except subprocess.CalledProcessError as exc:
        detail = (exc.stderr or str(exc))[-1200:]
        raise RuntimeError(f"Advertising overlay failed: {detail}") from exc
    finally:
        try:
            os.remove(temp_path)
        except OSError:
            pass
