#!/usr/bin/env python3
"""Clean Crate quality check (same grades as the app's Check tab).
Usage: python3 check_quality.py FILE [FILE...]  -> one JSON line per file:
{"file", "grade": "good"|"fine"|"low", "label", "cutoff_hz", "codec", "sample_rate", "kbps", "lossless", "seconds"}
"""
import json, subprocess, sys
import numpy as np

LOSSLESS = {"pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le", "pcm_s16be", "pcm_s24be", "pcm_s32be", "flac", "alac"}

def probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                          "stream=codec_name,sample_rate,bit_rate:format=bit_rate,duration", "-of", "json", path],
                         capture_output=True, text=True, timeout=60)
    j = json.loads(out.stdout or "{}")
    s = (j.get("streams") or [{}])[0]; f = j.get("format") or {}
    br = s.get("bit_rate") or f.get("bit_rate")
    return s.get("codec_name"), int(s.get("sample_rate") or 0), (int(br) // 1000 if br else None), float(f.get("duration") or 0)

def cutoff(path, sr):
    # 60 s from the middle of the track, mono, native rate
    dur = probe(path)[3]
    start = max(0, dur / 2 - 30)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(start), "-t", "60", "-i", path, "-ac", "1", "-f", "f32le", "-"],
                         capture_output=True, timeout=120).stdout
    x = np.frombuffer(raw, dtype=np.float32)
    if len(x) < 8192: return None
    n = 8192; hop = n // 2; win = np.hanning(n)
    frames = [(np.abs(np.fft.rfft(x[i:i + n] * win)) ** 2) for i in range(0, len(x) - n, hop)]
    p = np.mean(frames, axis=0); db = 10 * np.log10(p + 1e-20)
    freqs = np.fft.rfftfreq(n, 1 / sr)
    ref = np.median(db[(freqs > 2000) & (freqs < 10000)])
    # highest frequency still within 45 dB of the 2–10 kHz level (smoothed)
    sm = np.convolve(db, np.ones(9) / 9, mode="same")
    ok = np.where((sm > ref - 45) & (freqs > 10000))[0]
    return float(freqs[ok[-1]]) if len(ok) else 10000.0

def grade(path):
    codec, sr, kbps, secs = probe(path)
    if not codec: raise ValueError("not an audio file")
    lossless = codec in LOSSLESS
    c = cutoff(path, sr) if sr else None
    if sr and sr < 44000: g, label = "low", "Low quality"
    elif c is not None and c < 19400: g, label = "low", "Low quality"
    elif not lossless and kbps and kbps < 240: g, label = "low", "Low quality"
    elif not lossless or (c is not None and c < 20900): g, label = "fine", "Good enough"
    else: g, label = "good", "Club ready"
    return {"file": path, "grade": g, "label": label, "cutoff_hz": round(c) if c else None, "codec": codec,
            "sample_rate": sr, "kbps": kbps, "lossless": lossless, "seconds": round(secs)}

if __name__ == "__main__":
    for p in sys.argv[1:]:
        try: print(json.dumps(grade(p)))
        except Exception as e: print(json.dumps({"file": p, "error": str(e)}))
