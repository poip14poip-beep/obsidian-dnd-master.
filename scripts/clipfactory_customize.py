#!/usr/bin/env python3
"""Adapt the MIT-licensed OpenShorts self-hosted dashboard into ClipFactory."""
from pathlib import Path
import json
import os
import shutil

ROOT = Path(".")
def read(path):
    return (ROOT / path).read_text(encoding="utf-8")
def write(path, value):
    (ROOT / path).write_text(value, encoding="utf-8")
def replace_once(path, old, new):
    text = read(path)
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{path}: expected one occurrence, found {count}: {old[:120]!r}")
    write(path, text.replace(old, new, 1))

# A bare URL opens the working editor. Self-host mode is anonymous by default.
replace_once("dashboard/src/main.jsx",
    "    if (hash === '#app' || hash.startsWith('#app?') || hash === '#/app') return 'app';\n    return 'landing';",
    "    if (hash === '#landing') return 'landing';\n    if (hash === '#app' || hash.startsWith('#app?') || hash === '#/app') return 'app';\n    return 'app';")

# Social publishing credentials must not gate local video processing.
replace_once("dashboard/src/App.jsx",
    "  const keysMissing = !billingEnabled && (!geminiOk || !uploadPostKey);",
    "  const keysMissing = !billingEnabled && !geminiOk;")

# Prefer local LLM mode without the extra Gemini layout-picking call.
replace_once("dashboard/src/components/MediaInput.jsx",
    "    const [layout, setLayout] = useState(() => {\n        try { return localStorage.getItem('os_layout') || 'auto'; } catch { return 'auto'; }\n    });",
    "    const [layout, setLayout] = useState(() => {\n        try { return localStorage.getItem('os_layout') || 'none'; } catch { return 'none'; }\n    });\n    const [adFile, setAdFile] = useState(null);\n    const [adMode, setAdMode] = useState('auto');\n    const [adPosition, setAdPosition] = useState('bottom-right');\n    const [adScale, setAdScale] = useState(32);\n    const [adDelay, setAdDelay] = useState(0);\n    const [adChromaTolerance, setAdChromaTolerance] = useState(18);")
replace_once("dashboard/src/components/MediaInput.jsx",
    "            onProcess({ type: 'url', payload: url, acknowledged: true, outputFormat, ...advanced });",
    "            onProcess({ type: 'url', payload: url, acknowledged: true, outputFormat, adFile, adMode, adPosition, adScale, adDelay, adChromaTolerance, ...advanced });")
replace_once("dashboard/src/components/MediaInput.jsx",
    "            onProcess({ type: 'file', payload: file, acknowledged: true, outputFormat, ...advanced });",
    "            onProcess({ type: 'file', payload: file, acknowledged: true, outputFormat, adFile, adMode, adPosition, adScale, adDelay, adChromaTolerance, ...advanced });")

ad_ui = r'''
                <section className="mt-5 rounded-card border border-rule bg-paper2 p-4 text-left" aria-label="Рекламный слой">
                    <div className="flex items-center justify-between gap-3 mb-3">
                        <div>
                            <p className="eyebrow mb-1">ДОПОЛНИТЕЛЬНЫЙ СЛОЙ</p>
                            <h3 className="font-display text-base text-ink">Рекламный MP4</h3>
                            <p className="text-xs text-muted mt-1">Накладывается поверх каждого готового клипа. Звук рекламы не используется.</p>
                        </div>
                        <span className="text-xs text-muted">ОПЦИЯ</span>
                    </div>
                    <label className="block rounded-input border border-dashed border-rule2 p-4 text-center cursor-pointer hover:border-brass transition-colors">
                        <input type="file" accept="video/mp4,.mp4,video/quicktime,.mov" className="hidden"
                            onChange={(e) => setAdFile(e.target.files?.[0] || null)} />
                        {adFile ? (
                            <span className="flex items-center justify-center gap-2 text-sm text-ok">
                                <FileVideo size={16} /><span className="truncate max-w-[70%]">{adFile.name}</span>
                            </span>
                        ) : (
                            <span className="text-sm text-ink2">Выбрать рекламный MP4</span>
                        )}
                    </label>
                    {adFile && (
                        <button type="button" className="text-xs text-muted underline mt-2"
                            onClick={() => setAdFile(null)}>Убрать рекламный файл</button>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
                        <label className="block text-xs text-muted">Обработка фона
                            <select className="input-field mt-1" value={adMode} onChange={(e) => setAdMode(e.target.value)}>
                                <option value="auto">Авто: alpha / зелёный / обычный</option>
                                <option value="alpha">Прозрачный фон (alpha)</option>
                                <option value="chromakey">Зелёный фон (хромакей)</option>
                                <option value="opaque">Обычный прямоугольный MP4</option>
                            </select>
                        </label>
                        <label className="block text-xs text-muted">Позиция
                            <select className="input-field mt-1" value={adPosition} onChange={(e) => setAdPosition(e.target.value)}>
                                <option value="bottom-right">Снизу справа</option>
                                <option value="bottom-left">Снизу слева</option>
                                <option value="top-right">Сверху справа</option>
                                <option value="top-left">Сверху слева</option>
                                <option value="center">По центру</option>
                                <option value="bottom">Полоса снизу</option>
                            </select>
                        </label>
                        <label className="block text-xs text-muted">Размер рекламы · {adScale}%
                            <input className="w-full mt-2 accent-current" type="range" min="10" max="75" step="1"
                                value={adScale} onChange={(e) => setAdScale(Number(e.target.value))} />
                        </label>
                        <label className="block text-xs text-muted">Показать через · {adDelay} сек.
                            <input className="input-field mt-1" type="number" min="0" max="180" value={adDelay}
                                onChange={(e) => setAdDelay(Math.max(0, Math.min(180, Number(e.target.value) || 0)))} />
                        </label>
                        {adMode === 'chromakey' && (
                            <label className="block text-xs text-muted sm:col-span-2">Допуск удаления зелёного · {adChromaTolerance}
                                <input className="w-full mt-2 accent-current" type="range" min="5" max="50" value={adChromaTolerance}
                                    onChange={(e) => setAdChromaTolerance(Number(e.target.value))} />
                            </label>
                        )}
                    </div>
                </section>
'''
replace_once("dashboard/src/components/MediaInput.jsx",
    "                <SourceCost\n                    mode={mode}", ad_ui + "\n                <SourceCost\n                    mode={mode}")

# Both local-file and URL jobs use multipart when there is an ad file.
replace_once("dashboard/src/App.jsx",
'''      if (data.type === 'url') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({
          url: data.payload,
          acknowledged: !!data.acknowledged,
          output_format: data.outputFormat || 'auto',
          force_low_quality: forceLowQuality,
          ...Object.fromEntries(Object.entries(advanced).filter(([, v]) => v != null)),
        });
      } else if (data.type === 'thumbnail_session') {
        // Handover from Thumbnail Studio (issue #68): the video and transcript
        // already live server-side, keyed by the Studio session.
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({
          thumbnail_session_id: data.payload,
          acknowledged: !!data.acknowledged,
          output_format: data.outputFormat || 'auto',
          ...Object.fromEntries(Object.entries(advanced).filter(([, v]) => v != null)),
        });
      } else {
        const formData = new FormData();
        formData.append('file', data.payload);
        formData.append('acknowledged', data.acknowledged ? 'true' : 'false');
        formData.append('output_format', data.outputFormat || 'auto');
        for (const [k, v] of Object.entries(advanced)) {
          if (v != null) formData.append(k, v);
        }
        body = formData;
      }''',
'''      if (data.type === 'thumbnail_session') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({
          thumbnail_session_id: data.payload,
          acknowledged: !!data.acknowledged,
          output_format: data.outputFormat || 'auto',
          ...Object.fromEntries(Object.entries(advanced).filter(([, v]) => v != null)),
        });
      } else if (data.type === 'url' && !data.adFile) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({
          url: data.payload,
          acknowledged: !!data.acknowledged,
          output_format: data.outputFormat || 'auto',
          force_low_quality: forceLowQuality,
          ...Object.fromEntries(Object.entries(advanced).filter(([, v]) => v != null)),
        });
      } else {
        const formData = new FormData();
        if (data.type === 'url') formData.append('url', data.payload);
        else formData.append('file', data.payload);
        formData.append('acknowledged', data.acknowledged ? 'true' : 'false');
        formData.append('output_format', data.outputFormat || 'auto');
        formData.append('force_low_quality', forceLowQuality ? 'true' : 'false');
        for (const [k, v] of Object.entries(advanced)) {
          if (v != null) formData.append(k, v);
        }
        if (data.adFile) {
          formData.append('ad_file', data.adFile);
          formData.append('ad_mode', data.adMode || 'auto');
          formData.append('ad_position', data.adPosition || 'bottom-right');
          formData.append('ad_scale', String((Number(data.adScale) || 32) / 100));
          formData.append('ad_delay', String(Number(data.adDelay) || 0));
          formData.append('ad_chroma_tolerance', String(Number(data.adChromaTolerance) || 18));
        }
        body = formData;
      }'''
)

# Backend receives the optional ad asset; no auth is needed in self-host mode.
replace_once("app.py",
    "@app.post(\"/api/process\")\nasync def process_endpoint(\n    request: Request,\n    file: Optional[UploadFile] = File(None),\n    url: Optional[str] = Form(None),",
    "@app.post(\"/api/process\")\nasync def process_endpoint(\n    request: Request,\n    file: Optional[UploadFile] = File(None),\n    ad_file: Optional[UploadFile] = File(None),\n    ad_mode: Optional[str] = Form(\"auto\"),\n    ad_position: Optional[str] = Form(\"bottom-right\"),\n    ad_scale: Optional[str] = Form(\"0.32\"),\n    ad_delay: Optional[str] = Form(\"0\"),\n    ad_chroma_tolerance: Optional[str] = Form(\"18\"),\n    url: Optional[str] = Form(None),"
)
replace_once("app.py",
    "        source_end = body.get(\"source_end\")",
    "        source_end = body.get(\"source_end\")\n        ad_mode = body.get(\"ad_mode\", ad_mode)\n        ad_position = body.get(\"ad_position\", ad_position)\n        ad_scale = body.get(\"ad_scale\", ad_scale)\n        ad_delay = body.get(\"ad_delay\", ad_delay)\n        ad_chroma_tolerance = body.get(\"ad_chroma_tolerance\", ad_chroma_tolerance)"
)
replace_once("app.py", "    env = child_env()\n    if api_key:",
'''    env = child_env()
    # Optional ClipFactory ad overlay. Keep it in the job folder so the
    # asset follows the existing retention/cleanup rules.
    if ad_file is not None:
        ad_name = os.path.basename(ad_file.filename or "advert.mp4")
        if os.path.splitext(ad_name)[1].lower() not in (".mp4", ".mov", ".m4v"):
            raise HTTPException(status_code=400, detail="Рекламный файл должен быть MP4 или MOV")
        ad_path = os.path.join(job_output_dir, "clipfactory-ad-overlay.mp4")
        ad_size = 0
        try:
            with open(ad_path, "wb") as ad_out:
                while chunk := await ad_file.read(1024 * 1024):
                    ad_size += len(chunk)
                    if ad_size > 100 * 1024 * 1024:
                        raise HTTPException(status_code=413, detail="Рекламный ролик больше лимита 100 МБ")
                    ad_out.write(chunk)
            if ad_size == 0 or await asyncio.to_thread(_media_duration_seconds, ad_path) <= 0:
                raise HTTPException(status_code=400, detail="Не удалось прочитать рекламный MP4")
            scale = float(ad_scale or 0.32)
            delay = float(ad_delay or 0)
            tolerance = float(ad_chroma_tolerance or 18)
            if not (0.10 <= scale <= 0.75 and 0 <= delay <= 180 and 5 <= tolerance <= 50):
                raise ValueError("ad overlay settings are outside allowed limits")
            if ad_mode not in ("auto", "alpha", "chromakey", "opaque"):
                raise ValueError("unknown ad overlay mode")
            if ad_position not in ("bottom-right", "bottom-left", "top-right", "top-left", "center", "bottom"):
                raise ValueError("unknown ad overlay position")
            env.update({
                "CLIPFACTORY_AD_FILE": ad_path,
                "CLIPFACTORY_AD_MODE": ad_mode,
                "CLIPFACTORY_AD_POSITION": ad_position,
                "CLIPFACTORY_AD_SCALE": str(scale),
                "CLIPFACTORY_AD_DELAY": str(delay),
                "CLIPFACTORY_AD_CHROMA_TOLERANCE": str(tolerance),
            })
        except HTTPException:
            shutil.rmtree(job_output_dir, ignore_errors=True)
            _end_job_dir(job_id)
            raise
        except (ValueError, OSError) as exc:
            shutil.rmtree(job_output_dir, ignore_errors=True)
            _end_job_dir(job_id)
            raise HTTPException(status_code=400, detail=f"Ошибка рекламного слоя: {exc}")
    if api_key:''')
# Apply ad to final delivered file, after captions/hooks/watermark, with source
# audio as the sole mapped audio stream.
replace_once("main.py",
'''                        if os.environ.get("WATERMARK") == "1":
                            served = mark_delivery(served)
                        print(f"   ✅ Clip {i+1} ready: {clip_final_path}")''',
'''                        if os.environ.get("WATERMARK") == "1":
                            served = mark_delivery(served)
                        ad_path = os.environ.get("CLIPFACTORY_AD_FILE")
                        if ad_path and os.path.isfile(ad_path):
                            import clipfactory_overlay
                            clipfactory_overlay.apply_overlay(
                                served, ad_path,
                                mode=os.environ.get("CLIPFACTORY_AD_MODE", "auto"),
                                position=os.environ.get("CLIPFACTORY_AD_POSITION", "bottom-right"),
                                scale=float(os.environ.get("CLIPFACTORY_AD_SCALE", "0.32")),
                                delay=float(os.environ.get("CLIPFACTORY_AD_DELAY", "0")),
                                chroma_tolerance=float(os.environ.get("CLIPFACTORY_AD_CHROMA_TOLERANCE", "18")),
                            )
                        print(f"   ✅ Clip {i+1} ready: {clip_final_path}")''')

overlay_module = r'''"""ClipFactory ad overlay.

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
'''
write("clipfactory_overlay.py", overlay_module)

# Local model is opt-in. The application already supports an OpenAI-compatible
# local endpoint; this compose profile avoids external LLM API billing.
compose = read("docker-compose.yml")
if "ollama:" not in compose:
    compose += r'''

  # Optional local model: no paid Gemini/OpenAI calls for transcript selection.
  # Enable with docker compose --profile local-ai up -d, then pull qwen2.5:7b.
  ollama:
    image: ollama/ollama:latest
    profiles: ["local-ai"]
    ports:
      - "11434:11434"
    volumes:
      - ollama_models:/root/.ollama
    restart: unless-stopped

volumes:
  ollama_models:
'''
    write("docker-compose.yml", compose)

env_example = read(".env.example")
local_config = r'''# ClipFactory local-only AI (no API token):
# Start Ollama with docker compose --profile local-ai up -d
# Pull once with docker compose exec ollama ollama pull qwen2.5:7b
# Then uncomment these two values:
# LLM_BASE_URL=http://ollama:11434/v1
# LLM_MODEL=qwen2.5:7b

'''
if "ClipFactory local-only AI" not in env_example:
    write(".env.example", local_config + env_example)

readme = read("README.md")
intro = """# ClipFactory — self-hosted AI video editor

This branch adapts the MIT-licensed OpenShorts self-hosted editor. It keeps
the clip generator, transcription, vertical reframing, subtitles, clip editor
and FFmpeg pipeline, then adds a separate MP4 advertising overlay to every
finished clip. The ad soundtrack is never mapped; only source audio is kept.

## Quick start

1. Install Docker and Docker Compose on a server with at least 8 GB RAM.
2. Copy .env.example to .env and configure a model (Gemini or local Ollama).
3. Run docker compose up --build.
4. Open port 5175. Self-hosted mode opens directly in the editor: no account
   or login is required. Keep BILLING_ENABLED unset/off.

## No paid AI tokens

Start the optional local model with docker compose --profile local-ai up -d.
Then run docker compose exec ollama ollama pull qwen2.5:7b and set
LLM_BASE_URL=http://ollama:11434/v1 and LLM_MODEL=qwen2.5:7b in .env.
Whisper transcription, scene analysis and FFmpeg rendering run locally.
Automatic AI layout selection is disabled by default to avoid an extra Gemini
call. The model download is large and local inference uses your server's CPU/GPU.

## Ad overlay

Select a separate advertising MP4. Auto mode detects alpha, samples for green
screen chroma, or falls back to a normal opaque rectangle. Set position, size,
and start delay. Every finished clip is composited with FFmpeg. The final file
maps audio only from the source clip; the ad audio is ignored.

The original OpenShorts MIT LICENSE and NOTICE are retained.
"""
if not readme.startswith("# ClipFactory — self-hosted"):
    write("README.md", intro + "\n---\n\n## Original upstream documentation\n\n" + readme)

print("ClipFactory customization applied.")
