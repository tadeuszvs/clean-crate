package main

// Key detection for files no DJ software or tag has a key for (Dec 3, 2026), so the "ready to mix"
// bar and set prep work with any DJ software, or none. Same method as the app's Check tab: chroma from
// spectral peaks between 60 Hz and 2 kHz across 40 slices of the track, matched against major/minor
// key profiles. Weak or flat results give no key rather than a guess. Results are cached per file
// version, and only a few files are analyzed per run.

import (
	"math"
	"math/cmplx"
	"path/filepath"
)

var (
	majProf  = [12]float64{6.6, 2.0, 3.5, 2.3, 4.6, 4.0, 2.5, 5.2, 2.4, 3.7, 2.3, 3.4}
	minProf  = [12]float64{6.5, 2.7, 3.5, 5.4, 2.6, 3.5, 2.5, 5.2, 4.0, 2.7, 4.3, 3.2}
	camMaj   = [12]int{8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1}
	camMin   = [12]int{5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10}
	keyCache map[string]string
)

func profCorr(ch []float64, prof [12]float64, rot int) float64 {
	var mx, my float64
	for i := 0; i < 12; i++ {
		mx += ch[i]
		my += prof[i]
	}
	mx /= 12
	my /= 12
	var num, dx, dy float64
	for i := 0; i < 12; i++ {
		a, b := ch[(i+rot)%12]-mx, prof[i]-my
		num += a * b
		dx += a * a
		dy += b * b
	}
	if dx == 0 || dy == 0 {
		return 0
	}
	return num / math.Sqrt(dx*dy)
}

// keyFromSamples returns a Camelot key ("8A") or "" when the audio gives no clear key.
func keyFromSamples(x []float64, sr int) string {
	const N, count = 16384, 40
	half := N / 2
	if len(x) < N*3 {
		return ""
	}
	win := hann(N)
	lo := int(math.Max(2, math.Floor(60*float64(N)/float64(sr))))
	hi := int(math.Min(float64(half-2), math.Ceil(2000*float64(N)/float64(sr))))
	span := len(x) - N
	chroma := make([]float64, 12)
	used := 0
	buf := make([]complex128, N)
	mag := make([]float64, half)
	for w := 0; w < count; w++ {
		st := int(float64(span) * (0.1 + 0.8*float64(w)/float64(count-1)))
		e := 0.0
		for i := 0; i < N; i++ {
			v := x[st+i]
			e += v * v
			buf[i] = complex(v*win[i], 0)
		}
		if math.Sqrt(e/N) < 0.001 {
			continue
		}
		fft(buf)
		for k := lo - 1; k <= hi+1; k++ {
			mag[k] = cmplx.Abs(buf[k])
		}
		ch := make([]float64, 12)
		mx := 0.0
		for k := lo; k <= hi; k++ {
			if mag[k] > mag[k-1] && mag[k] >= mag[k+1] {
				midi := 69 + 12*math.Log2(float64(k)*float64(sr)/N/440)
				near := math.Round(midi)
				dev := math.Abs(midi - near)
				ch[((int(near)%12)+12)%12] += mag[k] * (1 - 1.6*dev)
			}
		}
		for i := 0; i < 12; i++ {
			mx = math.Max(mx, ch[i])
		}
		if mx <= 0 {
			continue
		}
		for i := 0; i < 12; i++ {
			chroma[i] += ch[i] / mx
		}
		used++
	}
	if used < 6 {
		return ""
	}
	mean, sd := 0.0, 0.0
	for i := 0; i < 12; i++ {
		mean += chroma[i] / 12
	}
	for i := 0; i < 12; i++ {
		sd += (chroma[i] - mean) * (chroma[i] - mean) / 12
	}
	if !(mean > 0) || math.Sqrt(sd)/mean < 0.12 {
		return ""
	}
	best, bestPC, bestMinor := -2.0, 0, false
	for r := 0; r < 12; r++ {
		if c := profCorr(chroma, majProf, r); c > best {
			best, bestPC, bestMinor = c, r, false
		}
		if c := profCorr(chroma, minProf, r); c > best {
			best, bestPC, bestMinor = c, r, true
		}
	}
	if best < 0.55 {
		return ""
	}
	if bestMinor {
		return itoa(camMin[bestPC]) + "A"
	}
	return itoa(camMaj[bestPC]) + "B"
}

func itoa(n int) string { return itoa64(int64(n)) }

// detectKey analyzes up to 10 minutes of a file (cached; "" = analyzed, no clear key).
func detectKey(f libFile, size, mod int64, budget *int) (string, bool) {
	if keyCache == nil {
		keyCache = map[string]string{}
		loadJSON(filepath.Join(dataDir, "keys.json"), &keyCache)
	}
	k := f.Rel + "|" + itoa64(size) + "|" + itoa64(mod)
	if v, ok := keyCache[k]; ok {
		return v, true
	}
	if *budget <= 0 {
		return "", false
	}
	*budget--
	const rate = 22050
	x, err := decodeMono(f.Full, 0, 600, rate)
	v := ""
	if err == nil {
		v = keyFromSamples(x, rate)
	}
	keyCache[k] = v
	return v, true
}
