#!/usr/bin/env python3
"""Persistent warm faster-whisper STT worker for the JARVIS bridge."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from faster_whisper import WhisperModel

MODEL_NAME = os.environ.get("JARVIS_WHISPER_MODEL", "base")
COMPUTE_TYPE = os.environ.get("JARVIS_WHISPER_COMPUTE", "int8")

model = WhisperModel(MODEL_NAME, device="cpu", compute_type=COMPUTE_TYPE)
sys.stdout.write(json.dumps({"event": "ready", "model": MODEL_NAME}) + "\n")
sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req_id = None
    wav_tmp = None
    try:
        req = json.loads(line)
        req_id = req.get("id")
        audio_path = req["path"]
        lang = req.get("language") or None
        hotwords = req.get("hotwords") or None

        target_path = audio_path
        if not audio_path.lower().endswith(".wav"):
            fd, wav_tmp = tempfile.mkstemp(suffix=".wav")
            os.close(fd)
            ffmpeg_bin = (
                shutil.which("ffmpeg")
                or ("/opt/homebrew/bin/ffmpeg" if os.path.exists("/opt/homebrew/bin/ffmpeg") else "ffmpeg")
            )
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-loglevel",
                    "error",
                    "-i",
                    audio_path,
                    "-ar",
                    "16000",
                    "-ac",
                    "1",
                    wav_tmp,
                ],
                check=True,
            )
            target_path = wav_tmp

        segments, _ = model.transcribe(
            target_path,
            language=lang,
            beam_size=1,
            # Skip non-speech before decoding: noise used to be decoded in
            # full, burning CPU and inventing phrases ("Thank you very much").
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 300, "speech_pad_ms": 200},
            condition_on_previous_text=False,
            no_speech_threshold=0.75,
            initial_prompt="Hey Jarvis.",
            hotwords=hotwords,
        )
        text = " ".join(seg.text.strip() for seg in segments).strip()
        lowered = text.lower().strip(" .!?,")
        if lowered in {
            "thanks for watching",
            "thank you for watching",
            "welcome to our channel",
            "welcome to the end of the video",
            "please subscribe",
        }:
            text = ""
        sys.stdout.write(json.dumps({"id": req_id, "text": text}) + "\n")
    except Exception as exc:
        sys.stdout.write(json.dumps({"id": req_id, "text": "", "error": str(exc)}) + "\n")
    finally:
        if wav_tmp and os.path.exists(wav_tmp):
            try:
                os.unlink(wav_tmp)
            except OSError:
                pass
    sys.stdout.flush()
