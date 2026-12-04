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
	"io"
	"os"
	"path/filepath"
	"regexp"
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
	K string  `json:"k,omitempty"` // key as the DJ software or the tags write it (Camelot when estimated)
	E int     `json:"e,omitempty"` // 1 = key estimated by Clean Crate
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
	D string  `json:"d,omitempty"` // date added (Rekordbox)
}

var (
	lastLib    time.Time
	tagsCache  map[string][]string
	libVersion = 3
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

// buildLibrary: the index, its summary, what he has been playing, and Rekordbox tracks that live
// outside his DJ folders. rb is the "__rbexport" record (may be nil).
func buildLibrary(items []map[string]any, rb map[string]any) map[string]any {
	files := listLibrary()
	gcache := map[string]map[string]string{}
	loadJSON(filepath.Join(dataDir, "grades.json"), &gcache)
	known, rbOK := rbKnown()
	if prefStr(items, "dj", "rekordbox") != "rekordbox" {
		rbOK = false
	}
	sources := djSources(items, rb)
	// BPM / key the app already knows from the store lookup, for files Clean Crate filed
	crateBK := map[string][2]any{}
	for _, i := range items {
		if lf := str(i["libraryFile"]); lf != "" {
			crateBK[lf] = [2]any{i["bpm"], i["key"]}
		}
	}
	budget, keyBudget := 150, 25
	out := make([]libEntry, 0, len(files))
	sum := map[string]any{}
	graded, low, inRB, withBPM, withKey, estKeys := 0, 0, 0, 0, 0, 0
	names := map[string]bool{}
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
		if f.Bad {
			e.G = "low" // anything in the low-quality folder is waiting for an upgrade, whatever the grade
		}
		n := normPath(f.Full)
		fileKey := strings.ToLower(filepath.Base(f.Full))
		names[fileKey] = true
		if rbOK && (known[n] || known["~"+tailKey(n)] || known["#"+fileKey]) {
			e.X = 1
			inRB++
		}
		if b := rbBPM[n]; b > 0 {
			e.B = b
		} else if b := rbBPM["#"+fileKey]; b > 0 {
			e.B = b
		}
		for _, src := range sources {
			x, ok := src.Tracks[fileKey]
			if !ok {
				continue
			}
			if e.B == 0 && x.B > 0 {
				e.B = x.B
			}
			if e.K == "" {
				e.K = x.K
			}
			if e.P == 0 {
				e.P = x.P
			}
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
		if e.K == "" {
			if k, ok := detectKey(f, fi.Size(), fi.ModTime().Unix(), &keyBudget); ok && k != "" {
				e.K, e.E = k, 1
				estKeys++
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
		out = append(out, e)
	}
	if tagsCache != nil && !cfg.DryRun {
		saveJSON(filepath.Join(dataDir, "tags.json"), tagsCache)
	}
	if keyCache != nil && !cfg.DryRun {
		saveJSON(filepath.Join(dataDir, "keys.json"), keyCache)
	}
	sort.Slice(out, func(a, b int) bool { return out[a].D > out[b].D })
	sum["files"], sum["graded"], sum["low"] = len(out), graded, low
	sum["rekordbox"], sum["inRekordbox"] = rbOK, inRB
	sum["bpm"], sum["key"], sum["keyEstimated"] = withBPM, withKey, estKeys
	rec := map[string]any{"kind": "library", "deleted": true, "q": "(your library)", "v": libVersion,
		"tracks": out, "sum": sum, "companion": version}
	var srcNames []any
	for _, src := range sources {
		srcNames = append(srcNames, map[string]any{"name": src.Name, "at": src.At.UTC().Format(time.RFC3339), "tracks": len(src.Tracks)})
	}
	rec["sources"] = srcNames
	if len(sources) > 0 {
		deltas, days := playDeltas(sources[0].Name, sources[0].At, sources[0].Tracks)
		rec["played"] = playedSummary(sources[0].Tracks, deltas, days, sources[0].Name, soundMe(items))
	}
	if pa := playlistArtists(items, rb, sources, out); len(pa) > 0 {
		rec["playlistArtists"] = pa
	}
	if rb != nil {
		st := strayFiles(rb, names)
		rec["strays"] = st
	}
	return rec
}

// strayFiles: tracks in his Rekordbox that are on this computer but outside his DJ folders (and not
// Rekordbox's own sampler or demo sounds, and not already in the DJ folder under the same name).
func strayFiles(rb map[string]any, inLib map[string]bool) []any {
	assets, low := normPath(cfg.Assets)+"/", normPath(lowRoot())+"/"
	out := []any{}
	for _, p := range rbRecordPaths(rb) {
		n := normPath(p)
		if strings.HasPrefix(n, assets) || (low != "/" && strings.HasPrefix(n, low)) || !audioExt.MatchString(n) {
			continue
		}
		if rbNotMusic(n) {
			continue
		}
		if inLib[strings.ToLower(filepath.Base(filepath.FromSlash(p)))] {
			continue
		}
		if fi, err := os.Stat(filepath.FromSlash(p)); err != nil || fi.IsDir() {
			continue
		}
		out = append(out, p)
		if len(out) >= 400 {
			break
		}
	}
	return out
}

// playedSummary: what he has been playing. With two exports a month apart it's the plays in between;
// with one it's all-time plays, with recently added tracks counting more (Rekordbox exports have no
// last-played date). Collabs credit each artist ("Oppidan & Pocket" counts for Oppidan), real duos
// stay whole ("Chase & Status"), and remixers get credit ("Thank You (MPH Remix)" counts for MPH).
func playedSummary(tracks map[string]rbExpTrack, deltas map[string]int, days int, src string, me map[string]bool) map[string]any {
	credit := creditsFor(tracks)
	now := time.Now()
	type pc struct {
		a, t string
		n    int
		w    float64
	}
	var list []pc
	for name, x := range tracks {
		n := x.P
		if deltas != nil {
			n = deltas[name]
		}
		if n <= 0 {
			continue
		}
		w := float64(n)
		if deltas == nil {
			w *= recency(x.D, now)
		}
		t := x.T
		if t == "" {
			t = strings.TrimSuffix(name, filepath.Ext(name))
		}
		list = append(list, pc{x.A, t, n, w})
	}
	if len(list) == 0 {
		return nil
	}
	sort.Slice(list, func(a, b int) bool {
		if list[a].w != list[b].w {
			return list[a].w > list[b].w
		}
		return list[a].t < list[b].t
	})
	score := map[string]float64{}
	plays := map[string]int{}
	names := map[string]string{}
	for _, x := range list {
		for _, a := range credit(x.a, x.t) {
			k := normText(a)
			if me[k] {
				continue // his own tracks aren't taste
			}
			score[k] += x.w
			plays[k] += x.n
			if names[k] == "" || strings.ToLower(names[k]) == names[k] {
				names[k] = a
			}
		}
	}
	var al []map[string]any
	for k, w := range score {
		al = append(al, map[string]any{"a": names[k], "n": plays[k], "w": float64(int(w*10)) / 10})
	}
	sort.Slice(al, func(a, b int) bool {
		if al[a]["w"].(float64) != al[b]["w"].(float64) {
			return al[a]["w"].(float64) > al[b]["w"].(float64)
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
		top = append(top, map[string]any{"q": strings.TrimPrefix(x.a+" - "+x.t, " - "), "n": x.n})
	}
	span := "all time, recent tracks counting most"
	if deltas != nil {
		span = "in the last " + strconv.Itoa(days) + " days"
	}
	return map[string]any{"span": span, "artists": al, "tracks": top, "source": src}
}

// recency: how much an all-time play count says about now, from when the track was added.
func recency(added string, now time.Time) float64 {
	t, err := time.Parse("2006-01-02", added)
	if err != nil {
		return 0.5
	}
	d := now.Sub(t).Hours() / 24
	switch {
	case d <= 120:
		return 1
	case d <= 240:
		return 0.55
	case d <= 365:
		return 0.35
	}
	return 0.2
}

var (
	ampSep   = regexp.MustCompile(`\s*&\s*|\s+and\s+`)
	remixRe  = regexp.MustCompile(`(?i)[\(\[]\s*([^()\[\]]+?)\s+(remix|edit|vip|bootleg|flip|rework|refix|dub|mix)\s*[\)\]]`)
	notNames = regexp.MustCompile(`(?i)^(original|extended|radio|club|dub|instrumental|clean|explicit|vip|the|mixed)$`)
)

// creditsFor learns which "A & B" names are duos: neither name ever appears without the other.
func creditsFor(tracks map[string]rbExpTrack) func(a, t string) []string {
	chunks := func(a string) []string {
		var out []string
		for _, c := range playedSep.Split(a, -1) {
			if c = strings.TrimSpace(c); c != "" {
				out = append(out, c)
			}
		}
		return out
	}
	// in how many credits each name appears, and each pair together
	part, pair := map[string]int{}, map[string]int{}
	for _, x := range tracks {
		for _, c := range chunks(x.A) {
			var ks []string
			seen := map[string]bool{}
			for _, p := range ampSep.Split(c, -1) {
				if k := normText(p); k != "" && !seen[k] {
					part[k]++
					seen[k] = true
					ks = append(ks, k)
				}
			}
			for i := 0; i < len(ks); i++ {
				for j := i + 1; j < len(ks); j++ {
					pair[ks[i]+"|"+ks[j]]++
					pair[ks[j]+"|"+ks[i]]++
				}
			}
		}
	}
	isDuo := func(a, b string) bool {
		ka, kb := normText(a), normText(b)
		n := pair[ka+"|"+kb]
		return n >= 2 && n == part[ka] && n == part[kb]
	}
	return func(a, t string) []string {
		var out []string
		add := func(n string) {
			n = strings.TrimSpace(n)
			if n == "" || notNames.MatchString(n) {
				return
			}
			for _, o := range out {
				if normText(o) == normText(n) {
					return
				}
			}
			out = append(out, n)
		}
		for _, c := range chunks(a) {
			ps := ampSep.Split(c, -1)
			for i := 0; i < len(ps); i++ {
				if i+1 < len(ps) && isDuo(ps[i], ps[i+1]) {
					add(strings.TrimSpace(ps[i]) + " & " + strings.TrimSpace(ps[i+1]))
					i++
					continue
				}
				add(ps[i])
			}
		}
		if m := remixRe.FindStringSubmatch(t); m != nil {
			for _, c := range chunks(m[1]) {
				for _, p := range ampSep.Split(c, -1) {
					if len(strings.Fields(p)) <= 3 {
						add(p)
					}
				}
			}
		}
		return out
	}
}

// libraryPatch puts the index in the crate when it changed (at most every 20 minutes, sooner after a
// download) and at least every 6 hours.
func libraryPatch(items []map[string]any, patches map[string]map[string]any, force bool) {
	if cfg.Assets == "" || (!force && time.Since(lastLib) < 20*time.Minute) {
		return
	}
	lastLib = time.Now()
	rec := buildLibrary(items, rbExportPatch(items, patches))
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

// currentRB: the Rekordbox collection record this round (a fresh one from patches, else the crate's).
func currentRB(items []map[string]any, patches map[string]map[string]any) map[string]any {
	if p := patches["__rbexport"]; p != nil {
		return p
	}
	for _, i := range items {
		if str(i["id"]) == "__rbexport" {
			return i
		}
	}
	return nil
}

// playedSep splits co-artists but keeps duo names like "Chase & Status" whole.
var playedSep = regexp.MustCompile(`(?i)\s*(,|;|/|\bfeat\.?\s|\bft\.?\s|\sx\s|\swith\s)\s*`)
