package main

// Things the extension keeps failing at (after 6 tries over two rounds) stop being retried and go to
// the bell instead, so the laptop isn't opening the same page every few hours forever.

import (
	"fmt"
	"path/filepath"
	"sort"
	"sync"
)

type failRec struct {
	N        int    `json:"n"`
	Reason   string `json:"reason"`
	Track    string `json:"track"`
	Type     string `json:"type"`
	On       string `json:"on,omitempty"`
	Playlist string `json:"playlist,omitempty"`
	URL      string `json:"url,omitempty"`
}

const giveUpAfter = 6

var failMu sync.Mutex

func failKey(typ, id, on string) string { return typ + "|" + id + "|" + on }

func loadFails() map[string]*failRec {
	m := map[string]*failRec{}
	loadJSON(filepath.Join(dataDir, "ext-failures.json"), &m)
	return m
}

// noteResult counts failures per action; a success (or a reason that isn't a failure) clears it.
func noteResult(typ, id, on, playlist, track, reason, url string, ok bool) {
	if typ == "heartbeat" || reason == "not_ready" || reason == "signed_out" {
		return
	}
	failMu.Lock()
	defer failMu.Unlock()
	m := loadFails()
	k := failKey(typ, id, on)
	if ok {
		if _, had := m[k]; !had {
			return
		}
		delete(m, k)
	} else {
		r := m[k]
		if r == nil {
			r = &failRec{}
			m[k] = r
		}
		r.N++
		r.Reason, r.Track, r.Type, r.On, r.Playlist = reason, track, typ, on, playlist
		if url != "" {
			r.URL = url
		}
	}
	if !cfg.DryRun {
		saveJSON(filepath.Join(dataDir, "ext-failures.json"), m)
	}
}

func givenUp(typ, id, on string) bool {
	failMu.Lock()
	defer failMu.Unlock()
	r := loadFails()[failKey(typ, id, on)]
	return r != nil && r.N >= giveUpAfter
}

func giveUpNotices() []map[string]any {
	failMu.Lock()
	defer failMu.Unlock()
	var out []map[string]any
	for _, r := range loadFails() {
		if r.N < giveUpAfter {
			continue
		}
		where := map[string]string{"apple": "Apple Music", "sc": "SoundCloud"}[r.On]
		var txt string
		switch r.Type {
		case "playlist_add":
			txt = fmt.Sprintf("Couldn't add %s to %s on %s — add it by hand", r.Track, r.Playlist, where)
		case "apple_add":
			txt = fmt.Sprintf("Couldn't add %s to your Apple Music library — add it by hand", r.Track)
		case "sc_like":
			txt = fmt.Sprintf("Couldn't like %s on SoundCloud — like it by hand", r.Track)
		case "sc_unlike":
			txt = fmt.Sprintf("Couldn't unlike %s on SoundCloud — unlike it by hand", r.Track)
		case "cart_add":
			txt = fmt.Sprintf("Couldn't add %s to the store cart — add it by hand", r.Track)
		default:
			txt = fmt.Sprintf("Couldn't finish %s for %s", r.Type, r.Track)
		}
		n := map[string]any{"text": "Clean Crate — " + txt + " (" + r.Reason + ")"}
		if r.URL != "" {
			n["url"] = r.URL
			n["text"] = str(n["text"]) + ": " + r.URL
		}
		out = append(out, n)
	}
	// stable order: the bell list is compared with the saved one, and a reshuffle would cost a crate write
	sort.Slice(out, func(a, b int) bool { return str(out[a]["text"]) < str(out[b]["text"]) })
	return out
}
