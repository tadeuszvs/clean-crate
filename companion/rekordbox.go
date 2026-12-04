package main

// Rekordbox bridge, without touching Rekordbox's database or clicking anything.
//
//  1. Which tracks has Rekordbox already imported? Rekordbox writes an analysis file (ANLZ0000.DAT)
//     for every analyzed track, and that file holds the track's path (PPTH tag). We only READ those.
//  2. Every audio file in the DJ folder (plus Clean Crate's low-quality filings) that Rekordbox has
//     not analyzed yet goes into _Clean Crate/rekordbox.xml, in "Clean Crate · <genre>" playlists,
//     newest first. Tracks drop out of the XML as soon as Rekordbox has analyzed them, so nothing is
//     ever offered twice and the XML never carries cue points or grids that could overwrite yours.
//  3. In Rekordbox (rekordbox xml in the browser): right-click Clean Crate → Import Playlist.
//     Rekordbox imports and analyzes them with its own settings. The bell says when tracks are waiting.

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
	"unicode/utf16"
)

var (
	extraNotices []map[string]any // companion-made bell notes (merged into __notices)
	rbSample     []string
	rbRoots      []string
	lastRB       time.Time
	rbBPM        = map[string]float64{} // track path (and "#file name") -> BPM from Rekordbox's beat grid
)

// anlzBPM reads the beat grid (PQTZ tag) of an ANLZ file and returns the tempo most beats have.
func anlzBPM(b []byte) float64 {
	i := bytes.Index(b, []byte("PQTZ"))
	if i < 0 || i+24 > len(b) {
		return 0
	}
	hl := int(binary.BigEndian.Uint32(b[i+4:]))
	n := int(binary.BigEndian.Uint32(b[i+20:]))
	s := i + hl
	if hl < 24 || n <= 0 {
		return 0
	}
	counts := map[int]int{}
	best, bestN := 0, 0
	for k := 0; k < n && s+k*8+8 <= len(b); k++ {
		t := int(binary.BigEndian.Uint16(b[s+k*8+2:]))
		if t < 4000 || t > 25000 {
			continue
		}
		counts[t]++
		if counts[t] > bestN {
			best, bestN = t, counts[t]
		}
	}
	return float64(best) / 100
}

// rbAnlzRoots: every Rekordbox analysis folder on this computer (Rekordbox 6 and 7 can differ).
func rbAnlzRoots() []string {
	if d := os.Getenv("CC_RB_ANLZ"); d != "" {
		return []string{d}
	}
	base := filepath.Join(os.Getenv("APPDATA"), "Pioneer")
	if runtime.GOOS != "windows" {
		h, _ := os.UserHomeDir()
		base = filepath.Join(h, "Library", "Pioneer")
	}
	var out []string
	ents, _ := os.ReadDir(base)
	for _, e := range ents {
		if !e.IsDir() || !strings.HasPrefix(strings.ToLower(e.Name()), "rekordbox") {
			continue
		}
		for _, sub := range []string{filepath.Join("share", "PIONEER", "USBANLZ"), filepath.Join("share", "PIONEER")} {
			d := filepath.Join(base, e.Name(), sub)
			if fi, err := os.Stat(d); err == nil && fi.IsDir() {
				out = append(out, d)
				break
			}
		}
	}
	return out
}

// anlzPath pulls the track path out of an ANLZ .DAT file (PPTH tag, UTF-16 big-endian).
func anlzPath(b []byte) string {
	i := bytes.Index(b, []byte("PPTH"))
	if i < 0 || i+16 > len(b) {
		return ""
	}
	hl := int(binary.BigEndian.Uint32(b[i+4:]))
	pl := int(binary.BigEndian.Uint32(b[i+12:]))
	s := i + hl
	if hl < 16 || pl <= 0 || s+pl > len(b) {
		return ""
	}
	u := make([]uint16, 0, pl/2)
	for k := s; k+1 < s+pl; k += 2 {
		c := binary.BigEndian.Uint16(b[k:])
		if c == 0 {
			break
		}
		u = append(u, c)
	}
	return string(utf16.Decode(u))
}

// tailKey: "folder/file" — matches a track even when Rekordbox reaches the DJ folder by another route
// (a synced-drive path, another drive letter, a different user folder).
func tailKey(n string) string {
	parts := strings.Split(n, "/")
	if len(parts) >= 2 {
		return parts[len(parts)-2] + "/" + parts[len(parts)-1]
	}
	return n
}

func normPath(p string) string {
	p = strings.ToLower(strings.ReplaceAll(p, "\\", "/"))
	return strings.TrimRight(p, "/")
}

// rbKnown: normalized paths of every track Rekordbox has analyzed. ok=false when Rekordbox's
// analysis folder can't be read (not installed, other OS, or an unexpected format).
func rbKnown() (map[string]bool, bool) {
	roots := rbAnlzRoots()
	rbRoots = roots
	cachePath := filepath.Join(dataDir, "rb-anlz.json")
	cache := map[string]string{} // "file|size|mtime" -> track path
	loadJSON(cachePath, &cache)
	bpmPath := filepath.Join(dataDir, "rb-bpm.json")
	bpmCache := map[string]float64{}
	loadJSON(bpmPath, &bpmCache)
	nextBPM := map[string]float64{}
	rbBPM = map[string]float64{}
	next := map[string]string{}
	known := map[string]bool{}
	rbSample = nil
	files, found := 0, 0
	for _, root := range roots {
		filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.EqualFold(d.Name(), "ANLZ0000.DAT") {
				return nil
			}
			files++
			fi, err := d.Info()
			if err != nil {
				return nil
			}
			key := p + "|" + itoa64(fi.Size()) + "|" + itoa64(fi.ModTime().Unix())
			tp, ok := cache[key]
			bpm, okB := bpmCache[key]
			if !ok || !okB {
				if b, err := os.ReadFile(p); err == nil {
					tp, bpm = anlzPath(b), anlzBPM(b)
				}
			}
			next[key] = tp
			nextBPM[key] = bpm
			if tp != "" {
				found++
				n := normPath(tp)
				if bpm > 0 {
					rbBPM[n] = bpm
					rbBPM["#"+n[strings.LastIndex(n, "/")+1:]] = bpm
				}
				known[n] = true
				known["~"+tailKey(n)] = true
				known["#"+n[strings.LastIndex(n, "/")+1:]] = true // Rekordbox 7 often keeps only "?/<file name>"
				if len(rbSample) < 12 && (len(rbSample) < 4 || strings.Contains(n, "/ukg/")) {
					rbSample = append(rbSample, tp)
				}
			}
			return nil
		})
	}
	saveJSON(cachePath, next)
	saveJSON(bpmPath, nextBPM)
	// a library with tracks but no readable paths means the format changed: don't trust it
	if files == 0 || found*2 < files {
		return known, false
	}
	return known, true
}

type rbTrack struct {
	Full, Rel, Genre string
	Low              bool
	Mod              time.Time
}

func fileURL(p string) string {
	p = filepath.ToSlash(p)
	segs := strings.Split(p, "/")
	for k, s := range segs {
		if k == 0 && len(s) == 2 && s[1] == ':' {
			continue
		}
		segs[k] = url.PathEscape(s)
	}
	u := strings.Join(segs, "/")
	if !strings.HasPrefix(u, "/") {
		u = "/" + u
	}
	return "file://localhost" + u
}

func xmlAttr(s string) string {
	var b bytes.Buffer
	xml.EscapeText(&b, []byte(s))
	return strings.ReplaceAll(b.String(), `"`, "&quot;")
}

// rekordboxSync rebuilds rekordbox.xml with the tracks Rekordbox doesn't have yet. Returns how many.
func rekordboxSync(items []map[string]any, force bool) int {
	if cfg.Assets == "" || prefStr(items, "dj", "rekordbox") != "rekordbox" {
		extraNotices = nil
		return 0
	}
	if !force && time.Since(lastRB) < 5*time.Minute {
		return -1
	}
	lastRB = time.Now()
	extraNotices = nil
	known, ok := rbKnown()
	cc := filepath.Join(cfg.Assets, "_Clean Crate")

	// low-quality files Clean Crate filed (the user's own low-quality folder is left alone)
	lowFiled := map[string]bool{}
	recentFiled := map[string]bool{}
	if b, err := os.ReadFile(filepath.Join(cc, "rekordbox-queue.jsonl")); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			var q map[string]any
			if json.Unmarshal([]byte(l), &q) != nil {
				continue
			}
			rel := str(q["import"])
			if rel == "" {
				continue
			}
			if strings.HasPrefix(rel, "BADQUALITY/") {
				lowFiled[rel] = true
			}
			if t, err := time.Parse(time.RFC3339, str(q["at"])); err == nil && time.Since(t) < 30*24*time.Hour {
				recentFiled[rel] = true
			}
		}
	}
	var tracks []rbTrack
	add := func(full, rel string, low bool) {
		if n := normPath(full); ok && (known[n] || known["~"+tailKey(n)] || known["#"+strings.ToLower(filepath.Base(full))]) {
			return
		}
		if !ok && !recentFiled[rel] {
			return // can't see what Rekordbox has: only offer what Clean Crate filed recently
		}
		fi, err := os.Stat(full)
		if err != nil || fi.IsDir() {
			return
		}
		g := strings.SplitN(strings.TrimPrefix(rel, "BADQUALITY/"), "/", 2)[0]
		g = strings.TrimSuffix(g, " BADQUALITY")
		if !strings.Contains(strings.TrimPrefix(rel, "BADQUALITY/"), "/") {
			g = "Other"
		}
		tracks = append(tracks, rbTrack{Full: full, Rel: rel, Genre: g, Low: low, Mod: fi.ModTime()})
	}
	filepath.WalkDir(cfg.Assets, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != cfg.Assets && (strings.HasPrefix(d.Name(), "_") || strings.HasPrefix(d.Name(), ".")) {
				return filepath.SkipDir
			}
			return nil
		}
		if audioExt.MatchString(d.Name()) {
			rel, _ := filepath.Rel(cfg.Assets, p)
			add(p, filepath.ToSlash(rel), false)
		}
		return nil
	})
	for rel := range lowFiled {
		if r, rr := resolveLow(rel, nil); r != "" {
			add(r, rr, true)
		}
	}
	sort.Slice(tracks, func(a, b int) bool { return tracks[a].Mod.After(tracks[b].Mod) })
	// the bridge owns Rekordbox imports now: mark the old click-through queue as handled
	if ok && !cfg.DryRun {
		dp := filepath.Join(cc, "rekordbox-done.txt")
		done := map[string]bool{}
		if b, err := os.ReadFile(dp); err == nil {
			for _, l := range strings.Split(string(b), "\n") {
				done[strings.TrimSpace(l)] = true
			}
		}
		var add []string
		for rel := range recentFiled {
			if !done[rel] {
				add = append(add, rel)
			}
		}
		if b, err := os.ReadFile(filepath.Join(cc, "rekordbox-queue.jsonl")); err == nil {
			for _, l := range strings.Split(string(b), "\n") {
				var q map[string]any
				if json.Unmarshal([]byte(l), &q) == nil && str(q["import"]) != "" && !done[str(q["import"])] && !recentFiled[str(q["import"])] {
					add = append(add, str(q["import"]))
					done[str(q["import"])] = true
				}
			}
		}
		if len(add) > 0 {
			appendText(dp, strings.Join(add, "\n")+"\n")
		}
	}

	lists := map[string][]int{}
	var order []string
	for k, t := range tracks {
		name := "Clean Crate · " + t.Genre
		if t.Low {
			name = "Clean Crate · Low quality"
		}
		if _, seen := lists[name]; !seen {
			order = append(order, name)
		}
		lists[name] = append(lists[name], k+1)
	}
	sort.Strings(order)
	// his sets (Set prep in the app): a playlist each under "Clean Crate Sets"; tracks Rekordbox
	// already has are listed by location only, so importing keeps their cues and grids
	coll := append([]rbTrack(nil), tracks...)
	idOf := map[string]int{}
	for k, t := range coll {
		idOf[normPath(t.Full)] = k + 1
	}
	sets := liveSets(items)
	var setIDs [][]int
	for _, st := range sets {
		var ids []int
		for _, f := range st.Fulls {
			n := normPath(f)
			if idOf[n] == 0 {
				fi, err := os.Stat(f)
				if err != nil {
					continue
				}
				coll = append(coll, rbTrack{Full: f, Mod: fi.ModTime()})
				idOf[n] = len(coll)
			}
			ids = append(ids, idOf[n])
		}
		setIDs = append(setIDs, ids)
	}
	var b strings.Builder
	b.WriteString("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<DJ_PLAYLISTS Version=\"1.0.0\">\n")
	b.WriteString("  <PRODUCT Name=\"Clean Crate\" Version=\"" + xmlAttr(version) + "\" Company=\"Clean Crate\"/>\n")
	fmt.Fprintf(&b, "  <COLLECTION Entries=\"%d\">\n", len(coll))
	for k, t := range coll {
		// only the file's own tags (or nothing): importing can never overwrite your metadata with guesses
		attrs := ""
		if p, err := probeCached(t.Full, t.Mod); err == nil {
			if p.Title != "" {
				attrs += " Name=\"" + xmlAttr(p.Title) + "\""
			}
			if p.Artist != "" {
				attrs += " Artist=\"" + xmlAttr(p.Artist) + "\""
			}
		}
		fmt.Fprintf(&b, "    <TRACK TrackID=\"%d\"%s Location=\"%s\"/>\n", k+1, attrs, xmlAttr(fileURL(t.Full)))
	}
	roots := 1
	if len(sets) > 0 {
		roots = 2
	}
	fmt.Fprintf(&b, "  </COLLECTION>\n  <PLAYLISTS>\n    <NODE Type=\"0\" Name=\"ROOT\" Count=\"%d\">\n", roots)
	fmt.Fprintf(&b, "      <NODE Type=\"0\" Name=\"Clean Crate\" Count=\"%d\">\n", len(order))
	for _, name := range order {
		ids := lists[name]
		fmt.Fprintf(&b, "        <NODE Name=\"%s\" Type=\"1\" KeyType=\"0\" Entries=\"%d\">\n", xmlAttr(name), len(ids))
		for _, id := range ids {
			fmt.Fprintf(&b, "          <TRACK Key=\"%d\"/>\n", id)
		}
		b.WriteString("        </NODE>\n")
	}
	b.WriteString("      </NODE>\n")
	if len(sets) > 0 {
		fmt.Fprintf(&b, "      <NODE Type=\"0\" Name=\"Clean Crate Sets\" Count=\"%d\">\n", len(sets))
		for k, st := range sets {
			fmt.Fprintf(&b, "        <NODE Name=\"%s\" Type=\"1\" KeyType=\"0\" Entries=\"%d\">\n", xmlAttr(st.Name), len(setIDs[k]))
			for _, id := range setIDs[k] {
				fmt.Fprintf(&b, "          <TRACK Key=\"%d\"/>\n", id)
			}
			b.WriteString("        </NODE>\n")
		}
		b.WriteString("      </NODE>\n")
	}
	b.WriteString("    </NODE>\n  </PLAYLISTS>\n</DJ_PLAYLISTS>\n")
	if !cfg.DryRun {
		os.MkdirAll(cc, 0o755)
		xp := filepath.Join(cc, "rekordbox.xml")
		if old, err := os.ReadFile(xp); err != nil || string(old) != b.String() {
			os.WriteFile(xp, []byte(b.String()), 0o644)
		}
		var waiting []string
		for _, t := range tracks {
			waiting = append(waiting, t.Rel)
		}
		saveJSON(filepath.Join(cc, "rekordbox-status.json"), map[string]any{
			"at": time.Now().Format(time.RFC3339), "rekordboxReadable": ok, "rekordboxTracks": len(known) / 3,
			"waiting": len(tracks), "files": waiting, "xml": xp, "sample": rbSample, "roots": rbRoots})
	}
	if len(tracks) > 0 {
		extraNotices = append(extraNotices, map[string]any{"text": fmt.Sprintf(
			"Rekordbox — %d new track%s ready. In Rekordbox, open rekordbox xml, right-click Clean Crate → Import Playlist.",
			len(tracks), map[bool]string{true: "", false: "s"}[len(tracks) == 1])})
	}
	return len(tracks)
}

var probeCache = map[string]Probe{}

// probeCached: tags only change when the file does, so read them once per file version.
func probeCached(path string, mod time.Time) (Probe, error) {
	k := path + "|" + itoa64(mod.Unix())
	if p, ok := probeCache[k]; ok {
		return p, nil
	}
	p, err := probe(path)
	if err == nil {
		if len(probeCache) > 5000 {
			probeCache = map[string]Probe{}
		}
		probeCache[k] = p
	}
	return p, err
}
