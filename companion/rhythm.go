package main

// Rhythm (Dec 5): the real tempo (85–180 BPM, not folded into 110–160 like the old bpm(), which turned
// 170 BPM jungle into ~113) and a breakbeat score, so jungle and breaks stop landing in UKG.
//
// Breakbeat score: UKG and house put the snare/clap on beats 2 and 4 and a steady kick under it; jungle
// and breaks chop the break, so the bright (snare/hat) hits land all over the 16th-note grid. The score is
// how much of the bright onset energy falls OFF the backbeat/8th positions, 0..1.
// Thresholds start from defaults and are tuned on his own folders (UKG vs Jungle417/DnB):
// _Clean Crate/rhythm-calibration.json.

import (
	"fmt"
	"log"
	"math"
	"math/cmplx"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

type rhythm struct {
	BPM    float64 `json:"bpm"`
	Breaks float64 `json:"breaks"`
}

type rhythmCal struct {
	BreaksJungle float64 `json:"breaksJungle"` // at or above: chopped breaks (jungle / breaks)
	Samples      int     `json:"samples"`
}

var (
	calOnce sync.Once
	cal     = rhythmCal{BreaksJungle: 0.55}
)

func rhythmCalibration() rhythmCal {
	calOnce.Do(func() {
		if cfg.Assets != "" {
			var c rhythmCal
			if loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "rhythm-calibration.json"), &c) == nil && c.BreaksJungle > 0 {
				cal = c
			}
		}
	})
	return cal
}

func analyzeRhythm(path string) rhythm {
	const sr, hop = 11025, 128
	x, err := decodeMono(path, 45, 60, sr)
	if err != nil || len(x) < sr*10 {
		return rhythm{}
	}
	n := len(x) / hop
	const fl = 512
	win := hann(fl)
	bins := fl/2 + 1
	prev := make([]float64, bins)
	low := make([]float64, 0, n)  // kick band (< 150 Hz)
	high := make([]float64, 0, n) // snare/hat band (> 2 kHz)
	all := make([]float64, 0, n)
	buf := make([]complex128, fl)
	kLow, kHigh := 150*fl/sr, 2000*fl/sr
	for f := 0; f*hop+fl <= len(x); f++ {
		for k := 0; k < fl; k++ {
			buf[k] = complex(x[f*hop+k]*win[k], 0)
		}
		fft(buf)
		var sl, sh, sa float64
		for k := 0; k < bins; k++ {
			m := math.Log1p(cmplx.Abs(buf[k]))
			if d := m - prev[k]; f > 0 && d > 0 {
				sa += d
				if k <= kLow {
					sl += d
				} else if k >= kHigh {
					sh += d
				}
			}
			prev[k] = m
		}
		if f > 0 {
			low, high, all = append(low, sl), append(high, sh), append(all, sa)
		}
	}
	whiten := func(v []float64) []float64 {
		o := make([]float64, len(v))
		for i := range v {
			a, c := 0.0, 0
			for d := -16; d < 16; d++ {
				if i+d >= 0 && i+d < len(v) {
					a += v[i+d]
					c++
				}
			}
			o[i] = math.Max(v[i]-a/float64(c), 0)
		}
		return o
	}
	sm, hi, lo := whiten(all), whiten(high), whiten(low)
	fps := float64(sr) / hop
	ac := func(lag float64) float64 {
		i := int(lag)
		fr := lag - float64(i)
		s := 0.0
		for t := 0; t+i+1 < len(sm); t++ {
			s += sm[t] * (sm[t+i]*(1-fr) + sm[t+i+1]*fr)
		}
		return s
	}
	// tempo: score candidates 85–180; a tempo and its half/double share evidence, so prefer the one whose
	// kick pattern repeats at the beat (kick on every beat or every other beat, never every half beat)
	best, bv := 0.0, -1.0
	for b := 85.0; b <= 180.001; b += 0.5 {
		lag := fps * 60 / b
		v := ac(lag) + ac(lag*2) + 0.5*ac(lag*4)
		if v > bv {
			bv, best = v, b
		}
	}
	// half/double: 85–95 vs 170–190 and 120–145 vs 60–72: decide by where the snares sit (below)
	r := rhythm{BPM: math.Round(best*10) / 10}
	// breakbeat score at the found tempo: phase-align a 16-step bar grid on the kick, then measure how much
	// bright energy is off the backbeat (steps 4 and 12) and off the 8ths
	step := fps * 60 / best / 4 // frames per 16th note
	if step < 2 {
		return r
	}
	bar := step * 16
	bestPh, bestK := 0.0, -1.0
	for ph := 0.0; ph < bar; ph += 1 {
		k := 0.0
		for t := ph; int(t) < len(lo); t += step * 4 { // kick on beats
			k += lo[int(t)]
		}
		if k > bestK {
			bestK, bestPh = k, ph
		}
	}
	var steps [16]float64
	for t, s := bestPh, 0; int(t) < len(hi); t, s = t+step, s+1 {
		i := int(t)
		m := 0.0
		for d := -1; d <= 1; d++ {
			if i+d >= 0 && i+d < len(hi) && hi[i+d] > m {
				m = hi[i+d]
			}
		}
		steps[s%16] += m
	}
	tot := 0.0
	for _, v := range steps {
		tot += v
	}
	if tot > 0 {
		on := 0.0
		for s := 0; s < 16; s += 2 { // 8th-note positions (hats) hold most energy in UKG/house
			on += steps[s]
		}
		on += steps[4] + steps[12] // backbeat counted twice: the snare on 2 and 4
		r.Breaks = math.Round(100*math.Max(0, 1-on/(tot+steps[4]+steps[12]))) / 100
	}
	if r.BPM <= 95 && r.Breaks >= rhythmCalibration().BreaksJungle*0.8 {
		r.BPM *= 2 // chopped breaks at "85" are jungle at 170 (half time is how the kick reads)
	}
	return r
}

// bpm keeps its old callers working, now with the real tempo.
func bpm(path string) float64 { return analyzeRhythm(path).BPM }

// rhythmFor: the analysis for a file, kept in rhythm-cache.json (by path, size and date) so each file is
// listened to once. At most 30 new files a tick, so a big collection is worked through over a few hours.
var (
	rhMu     sync.Mutex
	rhCache  map[string]rhythmEntry
	rhBudget = 30
	rhDirty  bool
)

type rhythmEntry struct {
	Sig string `json:"sig"`
	rhythm
}

func rhythmCachePath() string { return filepath.Join(dataDir, "rhythm-cache.json") }

func rhythmFor(path string) rhythm {
	fi, err := os.Stat(path)
	if err != nil {
		return rhythm{}
	}
	sig := fmt.Sprintf("%d-%d", fi.Size(), fi.ModTime().Unix())
	rhMu.Lock()
	if rhCache == nil {
		rhCache = map[string]rhythmEntry{}
		loadJSON(rhythmCachePath(), &rhCache)
	}
	if e, ok := rhCache[path]; ok && e.Sig == sig {
		rhMu.Unlock()
		return e.rhythm
	}
	if rhBudget <= 0 {
		rhMu.Unlock()
		return rhythm{}
	}
	rhBudget--
	rhMu.Unlock()
	r := analyzeRhythm(path)
	rhMu.Lock()
	rhCache[path] = rhythmEntry{Sig: sig, rhythm: r}
	rhDirty = true
	rhMu.Unlock()
	return r
}

// rhythmTick: called once per companion tick: saves new results and refills the budget.
func rhythmTick() {
	rhMu.Lock()
	defer rhMu.Unlock()
	if rhDirty {
		saveJSON(rhythmCachePath(), rhCache)
		rhDirty = false
	}
	rhBudget = 30
}

// calibrateRhythm (Dec 5): once, in the background, listen to up to 40 files from his UKG folder and 40
// from Jungle417 + DnB, and put the breakbeat threshold between the two groups. Written to
// _Clean Crate/rhythm-calibration.json with the numbers, so the choice can be checked.
func calibrateRhythm() {
	if cfg.Assets == "" {
		return
	}
	out := filepath.Join(cfg.Assets, "_Clean Crate", "rhythm-calibration.json")
	if _, err := os.Stat(out); err == nil {
		return
	}
	sample := func(dirs ...string) []float64 {
		var v []float64
		for _, d := range dirs {
			ents, _ := os.ReadDir(filepath.Join(cfg.Assets, d))
			for _, e := range ents {
				if len(v) >= 40 || e.IsDir() || !audioExt.MatchString(e.Name()) {
					continue
				}
				if r := analyzeRhythm(filepath.Join(cfg.Assets, d, e.Name())); r.BPM > 0 {
					v = append(v, r.Breaks)
				}
			}
		}
		sort.Float64s(v)
		return v
	}
	ukg, jng := sample("UKG"), sample("Jungle417", "DnB")
	if len(ukg) < 8 || len(jng) < 8 {
		return
	}
	// threshold: between the 85th percentile of UKG and the 25th percentile of jungle/DnB
	hi, lo := ukg[len(ukg)*85/100], jng[len(jng)/4]
	th := (hi + lo) / 2
	if lo <= hi {
		th = hi + 0.05 // overlapping: stay on the safe side (rather keep a garage tune in UKG)
	}
	saveJSON(out, map[string]any{"breaksJungle": math.Round(th*100) / 100, "samples": len(ukg) + len(jng), "ukg": ukg, "jungleDnb": jng, "at": time.Now().Format(time.RFC3339)})
	calOnce = sync.Once{}
	log.Println("rhythm calibrated:", th)
}
