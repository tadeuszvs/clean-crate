package main

// Library index for the app: the Home health score, set prep and a dig that knows what he plays.
// Everything here only READS:
//   - the DJ folder and Clean Crate's low-quality folder, with the grade from the weekly quality check
//   - BPM from Rekordbox's analysis files (the beat grid), and BPM / key / genre from the files' own tags
//   - key, BPM and play counts from a Rekordbox collection export (File → Export Collection in xml
//     format), when he has saved one in Documents, Desktop, Downloads, Music or the DJ folder.
// Rekordbox's own database is never opened.
// The index goes into the crate as "__library" (hidden), refreshed every 20 minutes when it changes
// and at least every 6 hours (that also tells the app the computer is connected).

import (
	"encoding/json"
	"encoding/xml"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

type libEntry struct {
	A string  `json:"a"`           // artist
	T string  `json:"t"`           // title
	G string  `json:"g,omitempty"` // grade: good | fine | low
	R string  `json:"r"`           // path inside the DJ folder ("BADQUALITY/…" for the low-quality folder)
	N string  `json:"n,omitempty"` // genre (folder)
	B float64 `json:"b,omitempty"` // BPM
	K string  `json:"k,omitempty"` // key as Rekordbox or the tags write it
	P int     `json:"p,omitempty"` // Rekordbox play count (from his export)
	X int     `json:"x,omitempty"` // 1 = in Rekordbox
	D int64   `json:"d,omitempty"` // file date (unix seconds)
}

type rbExpTrack struct {
	K string  `json:"k,omitempty"`
	B float64 `json:"b,omitempty"`
	P int     `json:"p,omitempty"`
	N string  `json:"n,omitempty"`
	A string  `json:"a,omitempty"`
	T string  `json:"t,omitempty"`
}

var (
	lastLib    time.Time
	expCache   struct{ key string; tracks map[string]rbExpTrack }
	tagsCache  map[string][]string
	libVersion = 2
)

// rbExportDirs: where Rekordbox's "Export Collection in xml format" file is likely saved.
func rbExportDirs() []string {
	h, _ := os.UserHomeDir()
	var d []string
	for _, s := range []string{"Documents", "Desktop", "Downloads", "Music", filepath.Join("OneDrive", "Documents"), filepath.Join("OneDrive", "Desktop")} {
		d = append(d, filepath.Join(h, s))
	}
	if cfg.Assets != "" {
		d = append(d, cfg.Assets, filepath.Join(cfg.Assets, "_Clean Crate"))
	}
	if x := os.Getenv("CC_RB_EXPORT_DIR"); x != "" {
		d = append([]string{x}, d...)
	}
	return d
}

// findRBExport: the newest Rekordbox collection export (not Clean Crate's own rekordbox.xml).
func findRBExport() (string, time.Time) {
	best, bestT := "", time.Time{}
	own := ""
	if cfg.Assets != "" {
		own = normPath(filepath.Join(cfg.Assets, "_Clean Crate", "rekordbox.xml"))
	}
	for _, dir := range rbExportDirs() {
		ents, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range ents {
			if e.IsDir() || !strings.EqualFold(filepath.Ext(e.Name()), ".xml") {
				continue
			}
			p := filepath.Join(dir, e.Name())
			if normPath(p) == own {
				continue
			}
			fi, err := e.Info()
			if err != nil || fi.Size() < 200 || fi.Size() > 400<<20 || !fi.ModTime().After(bestT) {
				continue
			}
			f, err := os.Open(p)
			if err != nil {
				continue
			}
			head := make([]byte, 4096)
			n, _ := io.ReadFull(f, head)
			f.Close()
			h := string(head[:n])
			if strings.Contains(h, "<DJ_PLAYLISTS") && strings.Contains(strings.ToLower(h), `name="rekordbox"`) {
				best, bestT = p, fi.ModTime()
			}
		}
	}
	return best, bestT
}

// readRBExport: every collection track of a Rekordbox export, by lower-case file name.
func readRBExport(p string) (map[string]rbExpTrack, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]rbExpTrack{}
	dec := xml.NewDecoder(f)
	inColl := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return out, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if t.Name.Local == "COLLECTION" {
				inColl = true
			}
			if t.Name.Local != "TRACK" || !inColl {
				continue
			}
			var e rbExpTrack
			loc := ""
			for _, a := range t.Attr {
				switch a.Name.Local {
				case "Location":
					loc = a.Value
				case "Tonality":
					e.K = a.Value
				case "AverageBpm":
					e.B, _ = strconv.ParseFloat(a.Value, 64)
				case "PlayCount":
					e.P, _ = strconv.Atoi(a.Value)
				case "Genre":
					e.N = a.Value
				case "Artist":
					e.A = a.Value
				case "Name":
					e.T = a.Value
				}
			}
			if loc == "" {
				continue
			}
			if u, err := url.PathUnescape(loc); err == nil {
				loc = u
			}
			name := strings.ToLower(loc[strings.LastIndexAny(loc, `/\`)+1:])
			out[name] = e
		case xml.EndElement:
			if t.Name.Local == "COLLECTION" {
				inColl = false
			}
		}
	}
	return out, nil
}

type playMemo struct {
	Exports []struct {
		At     string         `json:"at"`
		Counts map[string]int `json:"counts"`
	} `json:"exports"`
}

// playDeltas: plays since his previous export (nil when there's only one export so far).
func playDeltas(at time.Time, tr map[string]rbExpTrack) map[string]int {
	p := filepath.Join(dataDir, "rb-plays.json")
	var m playMemo
	loadJSON(p, &m)
	stamp := at.UTC().Format(time.RFC3339)
	if len(m.Exports) == 0 || m.Exports[len(m.Exports)-1].At != stamp {
		counts := map[string]int{}
		for k, e := range tr {
			if e.P > 0 {
				counts[k] = e.P
			}
		}
		m.Exports = append(m.Exports, struct {
			At     string         `json:"at"`
			Counts map[string]int `json:"counts"`
		}{stamp, counts})
		if len(m.Exports) > 2 {
			m.Exports = m.Exports[len(m.Exports)-2:]
		}
		if !cfg.DryRun {
			saveJSON(p, m)
		}
	}
	if len(m.Exports) < 2 {
		return nil
	}
	prev, cur := m.Exports[0].Counts, m.Exports[1].Counts
	d := map[string]int{}
	for k, n := range cur {
		if n > prev[k] {
			d[k] = n - prev[k]
		}
	}
	return d
}

func libGenre(rel string) string {
	r := strings.TrimPrefix(rel, "BADQUALITY/")
	if !strings.Contains(r, "/") {
		return ""
	}
	return strings.TrimSuffix(strings.SplitN(r, "/", 2)[0], " BADQUALITY")
}

// tagsFor: BPM, key and genre from the file's tags, cached per file version. Only `budget` new
// files are read per run, so the first index fills in over a few runs instead of blocking.
func tagsFor(f libFile, budget *int) []string {
	if tagsCache == nil {
		tagsCache = map[string][]string{}
		loadJSON(filepath.Join(dataDir, "tags.json"), &tagsCache)
	}
	fi, err := os.Stat(f.Full)
	if err != nil {
		return nil
	}
	k := f.Rel + "|" + itoa64(fi.Size()) + "|" + itoa64(fi.ModTime().Unix())
	if t, ok := tagsCache[k]; ok {
		return t
	}
	if *budget <= 0 {
		return nil
	}
	*budget--
	p, err := probe(f.Full)
	t := []string{"", "", ""}
	if err == nil {
		if p.BPM > 0 {
			t[0] = strconv.FormatFloat(p.BPM, 'f', -1, 64)
		}
		t[1], t[2] = p.Key, p.Genre
	}
	tagsCache[k] = t
	return t
}

// buildLibrary: the index, its summary and what he has been playing.
func buildLibrary(items []map[string]any) map[string]any {
	files := listLibrary()
	gcache := map[string]map[string]string{}
	loadJSON(filepath.Join(dataDir, "grades.json"), &gcache)
	known, rbOK := rbKnown()
	if prefStr(items, "dj", "rekordbox") != "rekordbox" {
		rbOK = false
	}
	expPath, expAt := findRBExport()
	var exp map[string]rbExpTrack
	var deltas map[string]int
	if expPath != "" {
		key := expPath + "|" + expAt.String()
		if expCache.key != key {
			if t, err := readRBExport(expPath); err == nil && len(t) > 0 {
				expCache.key, expCache.tracks = key, t
			}
		}
		if expCache.key == key {
			exp = expCache.tracks
			deltas = playDeltas(expAt, exp)
		}
	}
	// BPM / key the app already knows from the store lookup, for files Clean Crate filed
	crateBK := map[string][2]any{}
	for _, i := range items {
		if lf := str(i["libraryFile"]); lf != "" {
			crateBK[lf] = [2]any{i["bpm"], i["key"]}
		}
	}
	budget := 150
	out := make([]libEntry, 0, len(files))
	sum := map[string]any{}
	graded, low, inRB, withBPM, withKey, plays := 0, 0, 0, 0, 0, 0
	for _, f := range files {
		e := libEntry{R: f.Rel, N: libGenre(f.Rel)}
		fi, err := os.Stat(f.Full)
		if err != nil {
			continue
		}
		e.D = fi.ModTime().Unix()
		if c, ok := gcache[f.Rel+"|"+itoa64(fi.Size())+"|"+itoa64(fi.ModTime().Unix())]; ok {
			e.G, e.A, e.T = c["g"], c["a"], c["t"]
		}
		base := strings.TrimSuffix(filepath.Base(f.Full), filepath.Ext(f.Full))
		if e.T == "" {
			if k := strings.Index(base, " - "); k > 0 {
				e.A, e.T = strings.TrimSpace(base[:k]), strings.TrimSpace(base[k+3:])
			} else {
				e.T = base
			}
		}
		if f.Bad && e.G == "" {
			e.G = "low"
		}
		n := normPath(f.Full)
		fileKey := strings.ToLower(filepath.Base(f.Full))
		if rbOK && (known[n] || known["~"+tailKey(n)] || known["#"+fileKey]) {
			e.X = 1
			inRB++
		}
		if b := rbBPM[n]; b > 0 {
			e.B = b
		} else if b := rbBPM["#"+fileKey]; b > 0 {
			e.B = b
		}
		if x, ok := exp[fileKey]; ok {
			if e.B == 0 && x.B > 0 {
				e.B = x.B
			}
			e.K, e.P = x.K, x.P
			if e.N == "" {
				e.N = x.N
			}
		}
		if t := tagsFor(f, &budget); t != nil {
			if e.B == 0 && t[0] != "" {
				e.B, _ = strconv.ParseFloat(t[0], 64)
			}
			if e.K == "" {
				e.K = t[1]
			}
			if e.N == "" {
				e.N = t[2]
			}
		}
		if c, ok := crateBK[f.Rel]; ok {
			if e.B == 0 {
				e.B = num(c[0])
			}
			if e.K == "" {
				e.K = str(c[1])
			}
		}
		e.B = float64(int(e.B*10+0.5)) / 10
		if e.G != "" {
			graded++
		}
		if e.G == "low" {
			low++
		}
		if e.B > 0 {
			withBPM++
		}
		if e.K != "" {
			withKey++
		}
		plays += e.P
		out = append(out, e)
	}
	if tagsCache != nil && !cfg.DryRun {
		saveJSON(filepath.Join(dataDir, "tags.json"), tagsCache)
	}
	sort.Slice(out, func(a, b int) bool { return out[a].D > out[b].D })
	sum["files"], sum["graded"], sum["low"] = len(out), graded, low
	sum["rekordbox"], sum["inRekordbox"] = rbOK, inRB
	sum["bpm"], sum["key"] = withBPM, withKey
	rec := map[string]any{"kind": "library", "deleted": true, "q": "(your library)", "v": libVersion,
		"tracks": out, "sum": sum, "companion": version}
	if expPath != "" {
		rec["export"] = map[string]any{"file": filepath.Base(expPath), "at": expAt.UTC().Format(time.RFC3339), "plays": plays}
	}
	rec["played"] = playedSummary(out, deltas)
	return rec
}

// playedSummary: what he has been playing — since his last export when there are two, else all time.
func playedSummary(lib []libEntry, deltas map[string]int) map[string]any {
	type pc struct {
		e libEntry
		n int
	}
	var list []pc
	for _, e := range lib {
		n := e.P
		if deltas != nil {
			n = deltas[strings.ToLower(filepath.Base(e.R))]
		}
		if n > 0 {
			list = append(list, pc{e, n})
		}
	}
	if len(list) == 0 {
		return nil
	}
	sort.Slice(list, func(a, b int) bool { return list[a].n > list[b].n })
	artists := map[string]int{}
	names := map[string]string{}
	for _, x := range list {
		for _, a := range artistSep.Split(x.e.A, -1) {
			a = strings.TrimSpace(a)
			if a == "" {
				continue
			}
			k := normText(a)
			artists[k] += x.n
			names[k] = a
		}
	}
	var al []map[string]any
	for k, n := range artists {
		al = append(al, map[string]any{"a": names[k], "n": n})
	}
	sort.Slice(al, func(a, b int) bool {
		if al[a]["n"].(int) != al[b]["n"].(int) {
			return al[a]["n"].(int) > al[b]["n"].(int)
		}
		return str(al[a]["a"]) < str(al[b]["a"])
	})
	if len(al) > 15 {
		al = al[:15]
	}
	var top []map[string]any
	for k, x := range list {
		if k >= 30 {
			break
		}
		top = append(top, map[string]any{"q": strings.TrimPrefix(x.e.A+" - "+x.e.T, " - "), "n": x.n, "r": x.e.R})
	}
	span := "all time"
	if deltas != nil {
		span = "since your last export"
	}
	return map[string]any{"span": span, "artists": al, "tracks": top}
}

// libraryPatch puts the index in the crate when it changed (at most every 20 minutes, sooner after a
// download) and at least every 6 hours.
func libraryPatch(items []map[string]any, patches map[string]map[string]any, force bool) {
	if cfg.Assets == "" || (!force && time.Since(lastLib) < 20*time.Minute) {
		return
	}
	lastLib = time.Now()
	rec := buildLibrary(items)
	var cur map[string]any
	for _, i := range items {
		if str(i["id"]) == "__library" {
			cur = i
		}
	}
	sig := func(m map[string]any) string {
		c := map[string]any{}
		for k, v := range m {
			if k != "seen" && k != "updatedAt" && k != "id" && k != "added" && k != "__create" {
				c[k] = v
			}
		}
		b := mustJSON(c)
		var back map[string]any
		json.Unmarshal(b, &back)
		return string(mustJSON(back))
	}
	stale := true
	if cur != nil {
		if t, err := time.Parse(time.RFC3339, str(cur["seen"])); err == nil && time.Since(t) < 6*time.Hour {
			stale = false
		}
	}
	if cur == nil || stale || sig(cur) != sig(rec) {
		rec["__create"] = true
		rec["seen"] = time.Now().UTC().Format(time.RFC3339)
		patches["__library"] = rec
	}
}
