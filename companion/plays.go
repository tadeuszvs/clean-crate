package main

// Play counts (Dec 4): the monthly picks are sorted by how often he plays each song.
//   - Rekordbox: PlayCount from his collection export (files, and streams that are in his playlists).
//   - Apple Music: the Apple Music app's own library export (File → Library → Export Library…), an XML
//     file with a Play Count per song. Found in Downloads, _Clean Crate or Music\Apple Music; read only.
//   - SoundCloud doesn't share personal play counts.
// Each crate record gets plays: {apple: n, rb: n}; the app adds them up.

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	plistStart      = regexp.MustCompile(`<key>Track ID</key>`)
	plistField      = regexp.MustCompile(`<key>(Name|Artist|Play Count)</key>\s*<(?:string|integer)>([^<]*)</`)
	applePlaysCache struct {
		path string
		mod  time.Time
		m    map[string]int
	}
)

func xmlUnescape(s string) string {
	return strings.NewReplacer("&amp;", "&", "&lt;", "<", "&gt;", ">", "&quot;", `"`, "&apos;", "'", "&#38;", "&", "&#39;", "'").Replace(s)
}

// appleExport: the newest Apple Music / iTunes library export on this computer, if any.
func appleExport() (string, time.Time) {
	var dirs []string
	if cfg.Downloads != "" {
		dirs = append(dirs, cfg.Downloads)
	}
	if cfg.Assets != "" {
		dirs = append(dirs, filepath.Join(cfg.Assets, "_Clean Crate"))
	}
	if h, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(h, "Music", "Apple Music"), filepath.Join(h, "Music", "iTunes"))
	}
	best, bestT := "", time.Time{}
	for _, d := range dirs {
		ents, _ := os.ReadDir(d)
		for _, e := range ents {
			if e.IsDir() || !strings.EqualFold(filepath.Ext(e.Name()), ".xml") {
				continue
			}
			p := filepath.Join(d, e.Name())
			fi, err := e.Info()
			if err != nil || fi.Size() > 300<<20 || !fi.ModTime().After(bestT) {
				continue
			}
			f, err := os.Open(p)
			if err != nil {
				continue
			}
			head := make([]byte, 4096)
			n, _ := f.Read(head)
			f.Close()
			h := string(head[:n])
			if strings.Contains(h, "<!DOCTYPE plist") && strings.Contains(h, "Major Version") && strings.Contains(h, "Application Version") {
				best, bestT = p, fi.ModTime()
			}
		}
	}
	return best, bestT
}

// applePlays: song key -> play count from the newest export (re-read only when the file changes).
func applePlays() (map[string]int, time.Time) {
	p, mod := appleExport()
	if p == "" {
		return nil, time.Time{}
	}
	if applePlaysCache.path == p && applePlaysCache.mod.Equal(mod) {
		return applePlaysCache.m, mod
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, time.Time{}
	}
	out := map[string]int{}
	idx := plistStart.FindAllIndex(b, -1)
	for k, at := range idx {
		end := len(b)
		if k+1 < len(idx) {
			end = idx[k+1][0]
		}
		var name, artist string
		plays := 0
		for _, m := range plistField.FindAllSubmatch(b[at[0]:end], -1) {
			switch string(m[1]) {
			case "Name":
				if name == "" {
					name = xmlUnescape(string(m[2]))
				}
			case "Artist":
				if artist == "" {
					artist = xmlUnescape(string(m[2]))
				}
			case "Play Count":
				plays, _ = strconv.Atoi(string(m[2]))
			}
		}
		if name != "" && plays > 0 {
			out[keyOf(artist, name)] += plays
		}
	}
	applePlaysCache.path, applePlaysCache.mod, applePlaysCache.m = p, mod, out
	return out, mod
}

// playsPatches puts each song's play counts on its crate record (only when they changed).
func playsPatches(items []map[string]any, rb map[string]any, patches map[string]map[string]any) {
	ap, _ := applePlays()
	rbp := map[string]int{}
	if rb != nil {
		for _, t := range rbRecordTracks(rb) {
			if t.P > 0 {
				rbp[keyOf(t.A, t.T)] += t.P
			}
		}
	}
	inPref := preferredIndex(items, map[string]bool{}, true)
	for _, i := range items {
		if str(i["kind"]) != "" || i["deleted"] == true || strings.HasPrefix(str(i["id"]), "__") {
			continue
		}
		// is the song in his Apple Music library? (either way round: "Song - Artist" uploads) — the app
		// never calls those "SoundCloud only" (Dec 4)
		ia := inPref(songKey(i)) || inPref(keyOf(itemTitle(i), itemArtist(i)))
		if (i["inApple"] == true) != ia {
			id := str(i["id"])
			if patches[id] == nil {
				patches[id] = map[string]any{}
			}
			patches[id]["inApple"] = ia
			patches[id]["updatedAt"] = time.Now().UnixMilli()
		}
		k := songKey(i)
		a, r := ap[k], rbp[k]
		cur, _ := i["plays"].(map[string]any)
		if int(num(cur["apple"])) == a && int(num(cur["rb"])) == r {
			continue
		}
		if a == 0 && r == 0 && cur == nil {
			continue
		}
		id := str(i["id"])
		if patches[id] == nil {
			patches[id] = map[string]any{}
		}
		patches[id]["plays"] = map[string]any{"apple": a, "rb": r}
		patches[id]["updatedAt"] = time.Now().UnixMilli()
	}
}
