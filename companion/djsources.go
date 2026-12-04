package main

// What his DJ software knows: key, BPM and play counts per file, read without changing anything.
//   - Rekordbox: its collection export (File → Export Collection in xml format). The app can take the file
//     (drag it in), or the companion finds it in Documents / Desktop / Downloads / Music / the DJ folder.
//     Either way it becomes the crate record "__rbexport", which also carries his playlists and the
//     streaming-only tracks (Spotify, TIDAL, Beatport/SoundCloud streaming) Rekordbox lists.
//   - Traktor: collection.nml in Documents\Native Instruments\Traktor x.y (read directly, always current).
//   - VirtualDJ: Documents\VirtualDJ\database.xml.
//   - Serato: play history from Music\_Serato_\History\Sessions (BPM and key come from the file tags).
// Play counts are snapshotted, so "lately" means about the last month.

import (
	"encoding/binary"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

type djSource struct {
	Name   string
	At     time.Time
	Tracks map[string]rbExpTrack // lower-case file name -> what the DJ software knows
}

/* ---------------------------------------------------------------- Rekordbox collection export */

// rbFormat: bump when the record gains fields, so an older copy is read again from the file.
const rbFormat = 2

var streamLoc = regexp.MustCompile(`(?i)^(file://localhost/)?(spotify|tidal|soundcloud|beatport|beatsource|apple-?music|deezer):`)

// parseRBCollection reads a Rekordbox collection export into the "__rbexport" record shape:
// tracks {file name: [key, bpm, plays, artist, title, local path, genre, date added]},, playlists [{n, t:[file name or "~i"]}],
// streaming [{a, t, s (service), p (plays), d (date added)}].
func parseRBCollection(r io.Reader) (map[string]any, error) {
	dec := xml.NewDecoder(r)
	tracks := map[string]any{}
	idTo := map[string]string{}
	var streaming []any
	var playlists []any
	var curPL map[string]any
	var curT []any
	inColl := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			at := map[string]string{}
			for _, a := range t.Attr {
				at[a.Name.Local] = a.Value
			}
			switch {
			case t.Name.Local == "COLLECTION":
				inColl = true
			case t.Name.Local == "TRACK" && inColl:
				loc := at["Location"]
				if m := streamLoc.FindStringSubmatch(loc); m != nil {
					idTo[at["TrackID"]] = "~" + strconv.Itoa(len(streaming))
					plays, _ := strconv.Atoi(at["PlayCount"])
					streaming = append(streaming, map[string]any{"a": at["Artist"], "t": at["Name"], "s": strings.ToLower(m[2]), "p": plays, "d": at["DateAdded"]})
					continue
				}
				p := strings.TrimPrefix(loc, "file://localhost")
				if u, err := url.PathUnescape(p); err == nil {
					p = u
				}
				if len(p) > 3 && p[0] == '/' && p[2] == ':' {
					p = p[1:] // "/C:/Users/…" -> "C:/Users/…"
				}
				name := strings.ToLower(p[strings.LastIndexAny(p, `/\`)+1:])
				if name == "" {
					continue
				}
				bpm, _ := strconv.ParseFloat(at["AverageBpm"], 64)
				plays, _ := strconv.Atoi(at["PlayCount"])
				idTo[at["TrackID"]] = name
				tracks[name] = []any{at["Tonality"], bpm, plays, at["Artist"], at["Name"], p, at["Genre"], at["DateAdded"]}
			case t.Name.Local == "NODE" && at["Type"] == "1":
				curPL = map[string]any{"n": at["Name"]}
				curT = nil
			case t.Name.Local == "TRACK" && curPL != nil:
				if n := idTo[at["Key"]]; n != "" {
					curT = append(curT, n)
				}
			}
		case xml.EndElement:
			if t.Name.Local == "COLLECTION" {
				inColl = false
			}
			if t.Name.Local == "NODE" && curPL != nil {
				if len(curT) > 0 {
					curPL["t"] = curT
					playlists = append(playlists, curPL)
				}
				curPL = nil
			}
		}
	}
	if len(tracks)+len(streaming) == 0 {
		return nil, io.ErrUnexpectedEOF
	}
	if streaming == nil {
		streaming = []any{}
	}
	if playlists == nil {
		playlists = []any{}
	}
	return map[string]any{"kind": "rbexport", "deleted": true, "q": "(Rekordbox collection)",
		"tracks": tracks, "playlists": playlists, "streaming": streaming}, nil
}

func rbRecordTracks(rec map[string]any) map[string]rbExpTrack {
	out := map[string]rbExpTrack{}
	tr, _ := rec["tracks"].(map[string]any)
	for name, v := range tr {
		a, _ := v.([]any)
		if len(a) < 5 {
			continue
		}
		if len(a) >= 6 && rbNotMusic(str(a[5])) {
			continue // Rekordbox's own sampler sounds and demo tracks
		}
		e := rbExpTrack{K: str(a[0]), B: num(a[1]), P: int(num(a[2])), A: str(a[3]), T: str(a[4])}
		if f, ok := a[1].(float64); ok {
			e.B = f
		}
		if len(a) >= 8 {
			e.D = str(a[7])
		}
		out[name] = e
	}
	// streaming tracks count as played too (most of what he plays can be Apple Music streams)
	// (Dec 4) but only the ones in his Rekordbox playlists: streams added to the collection on the fly
	// (an audience request in a live set) aren't his repertoire
	st, _ := rec["streaming"].([]any)
	inPl := rbPlaylistsOf(rec)
	for n, v := range st {
		m, _ := v.(map[string]any)
		if m == nil || str(m["t"]) == "" || len(inPl["~"+itoa(n)]) == 0 {
			continue
		}
		out["~"+normText(str(m["a"]))+"|"+normText(str(m["t"]))] = rbExpTrack{A: str(m["a"]), T: str(m["t"]), P: int(num(m["p"])), D: str(m["d"])}
	}
	return out
}

func rbRecordPaths(rec map[string]any) []string {
	var out []string
	tr, _ := rec["tracks"].(map[string]any)
	for _, v := range tr {
		if a, _ := v.([]any); len(a) >= 6 && str(a[5]) != "" {
			out = append(out, str(a[5]))
		}
	}
	sort.Strings(out)
	return out
}

// rbExportPatch: a collection export file newer than the crate's copy becomes the new "__rbexport".
// Returns the record to use (the new one, the crate's, or nil).
func rbExportPatch(items []map[string]any, patches map[string]map[string]any) map[string]any {
	var cur map[string]any
	for _, i := range items {
		if str(i["id"]) == "__rbexport" {
			cur = i
		}
	}
	p, mod := findRBExport()
	if p == "" {
		return cur
	}
	if cur != nil && str(cur["by"]) == "app" && num(cur["v"]) < rbFormat {
		if t, err := time.Parse(time.RFC3339, str(cur["at"])); err == nil && t.After(mod.Add(time.Second)) {
			return cur // he dragged in a newer export than the file here
		}
	}
	if cur != nil && num(cur["v"]) >= rbFormat {
		if t, err := time.Parse(time.RFC3339, str(cur["at"])); err == nil && !mod.Truncate(time.Second).After(t.Add(time.Second)) {
			return cur
		}
	}
	f, err := os.Open(p)
	if err != nil {
		return cur
	}
	defer f.Close()
	rec, err := parseRBCollection(f)
	if err != nil {
		return cur
	}
	rec["at"] = mod.UTC().Format(time.RFC3339)
	rec["v"] = rbFormat
	rec["file"] = filepath.Base(p)
	rec["by"] = "companion"
	// round-trip so it looks like what comes back from the crate
	var back map[string]any
	jsonRoundTrip(rec, &back)
	back["__create"] = true
	patches["__rbexport"] = back
	return back
}

/* ---------------------------------------------------------------- Traktor */

func traktorNML() string {
	h, _ := os.UserHomeDir()
	if x := os.Getenv("CC_TRAKTOR_NML"); x != "" {
		return x
	}
	best, bt := "", time.Time{}
	for _, docs := range []string{filepath.Join(h, "Documents"), filepath.Join(h, "OneDrive", "Documents")} {
		ents, _ := os.ReadDir(filepath.Join(docs, "Native Instruments"))
		for _, e := range ents {
			p := filepath.Join(docs, "Native Instruments", e.Name(), "collection.nml")
			if fi, err := os.Stat(p); err == nil && fi.ModTime().After(bt) {
				best, bt = p, fi.ModTime()
			}
		}
	}
	return best
}

var traktorKeys = []string{"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"}

func readTraktor(p string) (map[string]rbExpTrack, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	dec := xml.NewDecoder(f)
	out := map[string]rbExpTrack{}
	var cur *rbExpTrack
	name := ""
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
			at := map[string]string{}
			for _, a := range t.Attr {
				at[a.Name.Local] = a.Value
			}
			switch t.Name.Local {
			case "ENTRY":
				cur, name = &rbExpTrack{A: at["ARTIST"], T: at["TITLE"]}, ""
			case "LOCATION":
				if cur != nil {
					name = strings.ToLower(at["FILE"])
				}
			case "INFO":
				if cur != nil {
					cur.P, _ = strconv.Atoi(at["PLAYCOUNT"])
					if k := at["KEY"]; k != "" {
						cur.K = k
					}
				}
			case "TEMPO":
				if cur != nil {
					cur.B, _ = strconv.ParseFloat(at["BPM"], 64)
				}
			case "MUSICAL_KEY":
				if cur != nil && cur.K == "" {
					if v, err := strconv.Atoi(at["VALUE"]); err == nil && v >= 0 && v < 24 {
						cur.K = traktorKeys[v%12]
						if v >= 12 {
							cur.K += "m"
						}
					}
				}
			}
		case xml.EndElement:
			if t.Name.Local == "ENTRY" && cur != nil {
				if name != "" {
					out[name] = *cur
				}
				cur = nil
			}
		}
	}
	return out, nil
}

/* ---------------------------------------------------------------- VirtualDJ */

func virtualDJDB() string {
	if x := os.Getenv("CC_VDJ_DB"); x != "" {
		return x
	}
	h, _ := os.UserHomeDir()
	for _, p := range []string{filepath.Join(h, "Documents", "VirtualDJ", "database.xml"), filepath.Join(h, "OneDrive", "Documents", "VirtualDJ", "database.xml"), filepath.Join(h, "Library", "Application Support", "VirtualDJ", "database.xml")} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func readVirtualDJ(p string) (map[string]rbExpTrack, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	dec := xml.NewDecoder(f)
	out := map[string]rbExpTrack{}
	var cur *rbExpTrack
	name := ""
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
			at := map[string]string{}
			for _, a := range t.Attr {
				at[a.Name.Local] = a.Value
			}
			switch t.Name.Local {
			case "Song":
				fp := at["FilePath"]
				cur, name = &rbExpTrack{}, strings.ToLower(fp[strings.LastIndexAny(fp, `/\`)+1:])
			case "Tags":
				if cur != nil {
					cur.A, cur.T, cur.K = at["Author"], at["Title"], at["Key"]
					if spb, err := strconv.ParseFloat(at["Bpm"], 64); err == nil && spb > 0 {
						cur.B = 60 / spb // VirtualDJ stores seconds per beat
					}
				}
			case "Infos":
				if cur != nil {
					cur.P, _ = strconv.Atoi(at["PlayCount"])
				}
			}
		case xml.EndElement:
			if t.Name.Local == "Song" && cur != nil {
				if name != "" {
					out[name] = *cur
				}
				cur = nil
			}
		}
	}
	return out, nil
}

/* ---------------------------------------------------------------- Serato history */

var audioPathRe = regexp.MustCompile(`(?i)[^\x00]+\.(mp3|wav|aiff?|flac|m4a|aac|alac|ogg)$`)

// seratoPlays counts, per file name, how many history entries played it. Each "oent" in a session
// file is one track loaded in that session; its path is the UTF-16 string ending in an audio extension.
func seratoPlays() (map[string]rbExpTrack, time.Time) {
	h, _ := os.UserHomeDir()
	dir := filepath.Join(h, "Music", "_Serato_", "History", "Sessions")
	if x := os.Getenv("CC_SERATO_SESSIONS"); x != "" {
		dir = x
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, time.Time{}
	}
	out := map[string]rbExpTrack{}
	newest := time.Time{}
	for _, e := range ents {
		if !strings.HasSuffix(strings.ToLower(e.Name()), ".session") {
			continue
		}
		fi, _ := e.Info()
		if fi != nil && fi.ModTime().After(newest) {
			newest = fi.ModTime()
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		for _, body := range seratoChunks(b, "oent") {
			if p := seratoPath(body); p != "" {
				n := strings.ToLower(p[strings.LastIndexAny(p, `/\`)+1:])
				x := out[n]
				x.P++
				out[n] = x
			}
		}
	}
	return out, newest
}

func seratoChunks(b []byte, tag string) [][]byte {
	var out [][]byte
	for i := 0; i+8 <= len(b); {
		t := string(b[i : i+4])
		n := int(binary.BigEndian.Uint32(b[i+4:]))
		if n < 0 || i+8+n > len(b) {
			break
		}
		if t == tag {
			out = append(out, b[i+8:i+8+n])
		}
		i += 8 + n
	}
	return out
}

// seratoPath: inside "adat", fields are id(4) len(4) data; the path is a UTF-16BE string field.
func seratoPath(oent []byte) string {
	for _, adat := range seratoChunks(oent, "adat") {
		for i := 0; i+8 <= len(adat); {
			n := int(binary.BigEndian.Uint32(adat[i+4:]))
			if n < 0 || i+8+n > len(adat) {
				break
			}
			d := adat[i+8 : i+8+n]
			if n >= 8 && n%2 == 0 && d[0] == 0 {
				u := make([]uint16, n/2)
				for k := range u {
					u[k] = binary.BigEndian.Uint16(d[k*2:])
				}
				s := strings.TrimRight(string(utf16.Decode(u)), "\x00")
				if audioPathRe.MatchString(s) && strings.ContainsAny(s, `/\`) {
					return s
				}
			}
			i += 8 + n
		}
	}
	return ""
}

/* ---------------------------------------------------------------- all sources */

// djSources: every DJ library Clean Crate can read on this computer, his chosen software first.
func djSources(items []map[string]any, rb map[string]any) []djSource {
	var out []djSource
	if rb != nil {
		at, _ := time.Parse(time.RFC3339, str(rb["at"]))
		out = append(out, djSource{Name: "rekordbox", At: at, Tracks: rbRecordTracks(rb)})
	}
	if p := traktorNML(); p != "" {
		if t, err := readTraktor(p); err == nil && len(t) > 0 {
			fi, _ := os.Stat(p)
			out = append(out, djSource{Name: "traktor", At: fi.ModTime(), Tracks: t})
		}
	}
	if p := virtualDJDB(); p != "" {
		if t, err := readVirtualDJ(p); err == nil && len(t) > 0 {
			fi, _ := os.Stat(p)
			out = append(out, djSource{Name: "virtualdj", At: fi.ModTime(), Tracks: t})
		}
	}
	if t, at := seratoPlays(); len(t) > 0 {
		out = append(out, djSource{Name: "serato", At: at, Tracks: t})
	}
	dj := prefStr(items, "dj", "rekordbox")
	sort.SliceStable(out, func(a, b int) bool { return out[a].Name == dj && out[b].Name != dj })
	return out
}

/* ---------------------------------------------------------------- "lately" */

type playSnap struct {
	At     string         `json:"at"`
	Counts map[string]int `json:"counts"`
}

// playDeltas keeps dated snapshots of play counts per source and returns plays since the snapshot
// about a month back (or the oldest one at least 3 days old). nil + 0 means "all time".
func playDeltas(src string, at time.Time, tr map[string]rbExpTrack) (map[string]int, int) {
	p := filepath.Join(dataDir, "plays-"+src+".json")
	var snaps []playSnap
	loadJSON(p, &snaps)
	counts := map[string]int{}
	for k, e := range tr {
		if e.P > 0 {
			counts[k] = e.P
		}
	}
	changed := func(a, b map[string]int) bool {
		if len(a) != len(b) {
			return true
		}
		for k, v := range a {
			if b[k] != v {
				return true
			}
		}
		return false
	}
	if n := len(snaps); n == 0 || (changed(snaps[n-1].Counts, counts) && at.Sub(parseT(snaps[n-1].At)) >= 20*time.Hour) {
		snaps = append(snaps, playSnap{at.UTC().Format(time.RFC3339), counts})
		if len(snaps) > 12 {
			snaps = snaps[len(snaps)-12:]
		}
		if !cfg.DryRun {
			saveJSON(p, snaps)
		}
	}
	var base *playSnap
	for k := len(snaps) - 1; k >= 0; k-- {
		if at.Sub(parseT(snaps[k].At)) >= 28*24*time.Hour {
			base = &snaps[k]
			break
		}
	}
	if base == nil && len(snaps) > 0 && at.Sub(parseT(snaps[0].At)) >= 3*24*time.Hour {
		base = &snaps[0]
	}
	if base == nil {
		return nil, 0
	}
	d := map[string]int{}
	for k, n := range counts {
		if n > base.Counts[k] {
			d[k] = n - base.Counts[k]
		}
	}
	return d, int(at.Sub(parseT(base.At)).Hours() / 24)
}

func parseT(s string) time.Time { t, _ := time.Parse(time.RFC3339, s); return t }

func jsonRoundTrip(v any, out any) { json.Unmarshal(mustJSON(v), out) }

func rbNotMusic(p string) bool {
	n := strings.ToLower(strings.ReplaceAll(p, "\\", "/"))
	return strings.Contains(n, "/rekordbox/sampler/") || strings.Contains(n, "/pioneerdj/demo") || strings.Contains(n, "/rekordbox/demo")
}
