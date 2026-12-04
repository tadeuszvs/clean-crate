package main

// Quality grading and BPM, ported from agent/check_quality.py and agent/bpm.py so the
// companion grades files exactly like the app's Check tab and the cloud job.

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"math/cmplx"
	"sort"
	"strconv"
	"strings"
)

var losslessCodecs = map[string]bool{"pcm_s16le": true, "pcm_s24le": true, "pcm_s32le": true, "pcm_f32le": true,
	"pcm_s16be": true, "pcm_s24be": true, "pcm_s32be": true, "flac": true, "alac": true}

type Probe struct {
	Codec      string
	SampleRate int
	Kbps       int
	Seconds    float64
	Title      string
	Artist     string
	BPM        float64 // the file's own tags, when it has them
	Key        string
	Genre      string
}

type Grade struct {
	Grade    string  `json:"grade"` // good | fine | low
	Label    string  `json:"label"`
	CutoffHz float64 `json:"cutoff_hz"`
	Codec    string  `json:"codec"`
	Lossless bool    `json:"lossless"`
	Kbps     int     `json:"kbps"`
}

func probe(path string) (Probe, error) {
	out, err := run(ffprobeBin(), "-v", "error", "-select_streams", "a:0", "-show_entries",
		"stream=codec_name,sample_rate,bit_rate:format=bit_rate,duration:format_tags", "-of", "json", path)
	if err != nil {
		return Probe{}, err
	}
	var j struct {
		Streams []map[string]any `json:"streams"`
		Format  map[string]any   `json:"format"`
	}
	if err := json.Unmarshal(out, &j); err != nil {
		return Probe{}, err
	}
	p := Probe{}
	if len(j.Streams) == 0 {
		return p, errors.New("not an audio file")
	}
	s := j.Streams[0]
	p.Codec, _ = s["codec_name"].(string)
	p.SampleRate = atoi(s["sample_rate"])
	br := atoi(s["bit_rate"])
	if br == 0 {
		br = atoi(j.Format["bit_rate"])
	}
	p.Kbps = br / 1000
	p.Seconds, _ = strconv.ParseFloat(str(j.Format["duration"]), 64)
	if tags, ok := j.Format["tags"].(map[string]any); ok {
		for k, v := range tags {
			switch strings.ToLower(k) {
			case "title":
				p.Title = str(v)
			case "artist":
				p.Artist = str(v)
			case "tbpm", "bpm", "tempo":
				if f, err := strconv.ParseFloat(strings.TrimSpace(str(v)), 64); err == nil && f >= 40 && f <= 250 {
					p.BPM = f
				}
			case "tkey", "initialkey", "initial key", "key":
				p.Key = strings.TrimSpace(str(v))
			case "genre":
				p.Genre = strings.TrimSpace(str(v))
			}
		}
	}
	return p, nil
}

func decodeMono(path string, start, dur float64, rate int) ([]float64, error) {
	args := []string{"-v", "error", "-ss", ftoa(start), "-t", ftoa(dur), "-i", path, "-ac", "1"}
	if rate > 0 {
		args = append(args, "-ar", strconv.Itoa(rate))
	}
	args = append(args, "-f", "f32le", "-")
	raw, err := run(ffmpegBin(), args...)
	if err != nil {
		return nil, err
	}
	x := make([]float64, len(raw)/4)
	for i := range x {
		x[i] = float64(math.Float32frombits(binary.LittleEndian.Uint32(raw[i*4:])))
	}
	return x, nil
}

func hann(n int) []float64 {
	w := make([]float64, n)
	for i := range w {
		w[i] = 0.5 - 0.5*math.Cos(2*math.Pi*float64(i)/float64(n-1))
	}
	return w
}

// fft is an in-place iterative radix-2 FFT (len(a) must be a power of two).
func fft(a []complex128) {
	n := len(a)
	for i, j := 1, 0; i < n; i++ {
		bit := n >> 1
		for ; j&bit != 0; bit >>= 1 {
			j ^= bit
		}
		j ^= bit
		if i < j {
			a[i], a[j] = a[j], a[i]
		}
	}
	for size := 2; size <= n; size <<= 1 {
		w := cmplx.Exp(complex(0, -2*math.Pi/float64(size)))
		for start := 0; start < n; start += size {
			wk := complex(1, 0)
			for k := 0; k < size/2; k++ {
				u, v := a[start+k], a[start+k+size/2]*wk
				a[start+k], a[start+k+size/2] = u+v, u-v
				wk *= w
			}
		}
	}
}

// cutoff: highest frequency above 10 kHz still within 45 dB of the 2–10 kHz level.
func cutoff(path string, sr int, dur float64) (float64, bool) {
	start := math.Max(0, dur/2-30)
	x, err := decodeMono(path, start, 60, 0)
	const n = 8192
	if err != nil || len(x) < n {
		return 0, false
	}
	win := hann(n)
	p := make([]float64, n/2+1)
	frames := 0
	buf := make([]complex128, n)
	for i := 0; i+n < len(x); i += n / 2 {
		for k := 0; k < n; k++ {
			buf[k] = complex(x[i+k]*win[k], 0)
		}
		fft(buf)
		for k := range p {
			m := cmplx.Abs(buf[k])
			p[k] += m * m
		}
		frames++
	}
	if frames == 0 {
		return 0, false
	}
	db := make([]float64, len(p))
	freq := func(k int) float64 { return float64(k) * float64(sr) / n }
	var mid []float64
	for k := range p {
		db[k] = 10 * math.Log10(p[k]/float64(frames)+1e-20)
		if f := freq(k); f > 2000 && f < 10000 {
			mid = append(mid, db[k])
		}
	}
	sort.Float64s(mid)
	ref := mid[len(mid)/2]
	if len(mid)%2 == 0 {
		ref = (mid[len(mid)/2-1] + mid[len(mid)/2]) / 2
	}
	best := 10000.0
	for k := range db {
		s, c := 0.0, 0
		for d := -4; d <= 4; d++ {
			if k+d >= 0 && k+d < len(db) {
				s += db[k+d]
			}
			c++
		}
		if s/float64(c) > ref-45 && freq(k) > 10000 {
			best = freq(k)
		}
	}
	return best, true
}

func gradeFile(path string) (Grade, Probe, error) {
	p, err := probe(path)
	if err != nil || p.Codec == "" {
		return Grade{}, p, errors.New("not an audio file")
	}
	g := Grade{Codec: p.Codec, Lossless: losslessCodecs[p.Codec], Kbps: p.Kbps}
	c, ok := 0.0, false
	if p.SampleRate > 0 {
		c, ok = cutoff(path, p.SampleRate, p.Seconds)
	}
	g.CutoffHz = math.Round(c)
	switch {
	case p.SampleRate > 0 && p.SampleRate < 44000:
		g.Grade, g.Label = "low", "Low quality"
	case ok && c < 19400:
		g.Grade, g.Label = "low", "Low quality"
	case !g.Lossless && p.Kbps > 0 && p.Kbps < 240:
		g.Grade, g.Label = "low", "Low quality"
	case !g.Lossless || (ok && c < 20900):
		g.Grade, g.Label = "fine", "Good enough"
	default:
		g.Grade, g.Label = "good", "Club ready"
	}
	return g, p, nil
}

// bpm: rough tempo folded into 110–160 (onset-flux autocorrelation), 0 when unknown.
func bpm(path string) float64 {
	const sr, hop = 11025, 256
	x, err := decodeMono(path, 45, 60, sr)
	if err != nil || len(x) < sr*10 {
		return 0
	}
	n := len(x) / hop
	win := hann(hop)
	prev := make([]float64, hop/2+1)
	flux := make([]float64, 0, n)
	buf := make([]complex128, hop)
	for f := 0; f < n; f++ {
		for k := 0; k < hop; k++ {
			buf[k] = complex(x[f*hop+k]*win[k], 0)
		}
		fft(buf)
		s := 0.0
		for k := range prev {
			m := math.Log1p(cmplx.Abs(buf[k]))
			if f > 0 && m > prev[k] {
				s += m - prev[k]
			}
			prev[k] = m
		}
		if f > 0 {
			flux = append(flux, s)
		}
	}
	sm := make([]float64, len(flux))
	for i := range flux {
		a := 0.0
		for d := -8; d < 8; d++ {
			if i+d >= 0 && i+d < len(flux) {
				a += flux[i+d]
			}
		}
		sm[i] = math.Max(flux[i]-a/16, 0)
	}
	maxLag := 140
	ac := make([]float64, maxLag+2)
	for lag := range ac {
		for i := 0; i+lag < len(sm); i++ {
			ac[lag] += sm[i] * sm[i+lag]
		}
	}
	interp := func(l float64) float64 {
		i := int(l)
		if i+1 >= len(ac) {
			return 0
		}
		fr := l - float64(i)
		return ac[i]*(1-fr) + ac[i+1]*fr
	}
	fps := float64(sr) / hop
	best, bv := 0.0, -1.0
	for b := 110.0; b <= 160.001; b += 0.25 {
		lag := fps * 60 / b
		v := interp(lag) + interp(lag*2) + interp(lag*4) + 0.5*interp(lag/2)
		if v > bv {
			bv, best = v, b
		}
	}
	return math.Round(best*10) / 10
}

func atoi(v any) int {
	i, _ := strconv.Atoi(str(v))
	return i
}
func str(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case nil:
		return ""
	}
	b, _ := json.Marshal(v)
	return string(b)
}
func ftoa(f float64) string { return strconv.FormatFloat(f, 'f', 2, 64) }
