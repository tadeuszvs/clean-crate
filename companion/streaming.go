package main

// Streaming-only tracks in his DJ software (Apple Music / Spotify / TIDAL inside Rekordbox) can't go on
// a USB stick or play without internet. Each one goes into the crate as an upgrade (Dec 3, 2026: "treated
// as upgrades until there's a high quality version in the assets folder"), the ones in his playlists
// first. They leave To get the usual way: once a good copy lands in the DJ folder.

import (
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var svcName = map[string]string{"apple-music": "Apple Music", "applemusic": "Apple Music", "spotify": "Spotify", "tidal": "TIDAL",
	"soundcloud": "SoundCloud", "beatport": "Beatport streaming", "beatsource": "Beatsource", "deezer": "Deezer"}

// rbPlaylistsOf: for each streaming index ("~i") and each file name, the playlists that use it.
func rbPlaylistsOf(rb map[string]any) map[string][]string {
	out := map[string][]string{}
	pls, _ := rb["playlists"].([]any)
	for _, p := range pls {
		m, _ := p.(map[string]any)
		t, _ := m["t"].([]any)
		for _, x := range t {
			k := str(x)
			if n := len(out[k]); n == 0 || out[k][n-1] != str(m["n"]) {
				out[k] = append(out[k], str(m["n"]))
			}
		}
	}
	return out
}

func streamingPatch(items []map[string]any, rb map[string]any, patches map[string]map[string]any) {
	if rb == nil {
		return
	}
	st, _ := rb["streaming"].([]any)
	if len(st) == 0 {
		return
	}
	have := map[string]bool{}
	for _, i := range items {
		if str(i["kind"]) != "" || strings.HasPrefix(str(i["id"]), "__") {
			continue
		}
		if b, _ := i["deleted"].(bool); b && i["cleanedAt"] == nil && i["removedWhy"] == nil {
			continue // a plain deleted record doesn't block; a cleaned (in library) or removed one does
		}
		have[skey(str(i["q"]))] = true
		have[songKey(i)] = true
	}
	for _, f := range listLibrary() {
		base := strings.TrimSuffix(filepath.Base(f.Full), filepath.Ext(f.Full))
		if f.Bad {
			continue // a low-quality file is exactly what still needs an upgrade
		}
		have[skey(base)] = true
	}
	inPl := rbPlaylistsOf(rb)
	ids := map[string]bool{}
	for _, i := range items {
		ids[str(i["id"])] = true
	}
	// streaming upgrades made before Dec 4 for streams that aren't in any playlist go back out
	// (never one already downloaded)
	inList := map[string]bool{}
	for n, v := range st {
		m, _ := v.(map[string]any)
		if m == nil || len(inPl["~"+itoa(n)]) == 0 {
			continue
		}
		q := str(m["t"])
		if a := str(m["a"]); a != "" {
			q = a + " - " + q
		}
		inList[mirrorID("ss", normText(q))] = true
	}
	for _, i := range items {
		id := str(i["id"])
		if str(i["streaming"]) != "" && strings.HasPrefix(id, "ss") && !inList[id] && i["deleted"] != true && str(i["status"]) != "got" {
			patches[id] = map[string]any{"deleted": true, "removedWhy": "a stream in your Rekordbox collection but in none of your playlists (not your repertoire)", "updatedAt": time.Now().UnixMilli()}
		}
	}
	type cand struct {
		id string
		p  map[string]any
		pl int
	}
	var add []cand
	now := time.Now().UnixMilli()
	for n, v := range st {
		m, _ := v.(map[string]any)
		if m == nil || str(m["t"]) == "" {
			continue
		}
		q := str(m["t"])
		if a := str(m["a"]); a != "" {
			q = a + " - " + q
		}
		id := mirrorID("ss", normText(q))
		if ids[id] || have[skey(q)] {
			continue
		}
		svc := svcName[str(m["s"])]
		if svc == "" {
			svc = str(m["s"])
		}
		pl := inPl["~"+itoa(n)]
		if len(pl) == 0 {
			continue // a stream that's only in the collection (an audience request): not his repertoire
		}
		p := map[string]any{"__create": true, "q": q, "status": "get", "found": "queued", "from": "upgrade",
			"have": "streaming only (" + svc + ")", "streaming": svc, "updatedAt": now, "added": now}
		if len(pl) > 0 {
			p["inPlaylists"] = pl
			p["priority"] = true
		}
		add = append(add, cand{id, p, len(pl)})
	}
	// the ones in his playlists first; a big first batch goes in over a few rounds so lookups keep up
	sort.SliceStable(add, func(a, b int) bool { return add[a].pl > add[b].pl })
	for k, c := range add {
		if k >= 120 {
			break
		}
		c.p["added"] = now - int64(k) // keeps playlist tracks on top in "newest first"
		patches[c.id] = c.p
	}
}

var origMix = regexp.MustCompile(`(?i)\s*[\(\[]\s*original( mix)?\s*[\)\]]`)

// skey: songKey, with "(Original Mix)" meaning the plain song (stores add it, Apple Music doesn't).
func skey(q string) string { return songKey(map[string]any{"q": origMix.ReplaceAllString(q, "")}) }
