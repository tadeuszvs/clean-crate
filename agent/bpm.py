#!/usr/bin/env python3
"""Rough BPM estimate (folded into 110-160): ffmpeg decode + onset autocorrelation."""
import subprocess, sys, numpy as np
def bpm(path, start=45, dur=60, sr=11025):
    raw = subprocess.run(['ffmpeg','-v','error','-ss',str(start),'-t',str(dur),'-i',path,'-ac','1','-ar',str(sr),'-f','f32le','-'],capture_output=True,timeout=60).stdout
    x = np.frombuffer(raw, dtype=np.float32)
    if len(x) < sr*10: return None
    hop = 256; n = len(x)//hop
    frames = x[:n*hop].reshape(n, hop)
    spec = np.abs(np.fft.rfft(frames*np.hanning(hop), axis=1))
    flux = np.maximum(0, np.diff(np.log1p(spec), axis=0)).sum(1)
    flux = np.maximum(flux - np.convolve(flux, np.ones(16)/16, 'same'), 0)
    ac = np.correlate(flux, flux, 'full')[len(flux)-1:]
    fps = sr/hop; best, bv = None, -1
    for b in np.arange(110, 160.01, 0.25):
        lag = fps*60/b
        v = sum(np.interp(lag*k, np.arange(len(ac)), ac) for k in (1,2,4)) + 0.5*np.interp(lag/2, np.arange(len(ac)), ac)
        if v > bv: bv, best = v, b
    return round(best, 1)
if __name__ == '__main__':
    for p in sys.argv[1:]: print(bpm(p), p)
