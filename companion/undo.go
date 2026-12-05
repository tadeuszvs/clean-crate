package main

// Undoing Clean Crate's own mistakes (Dec 4, 2026). A list in _Clean Crate/undo.json (written by whoever
// fixes the mistake) becomes to-dos for the extension: unlike a song on SoundCloud, take a song out of one
// of Clean Crate's own playlists. Each is done once (undo-done.json). When an unlike goes through, crate
// records that the mistaken like created are removed too, and it doesn't count as him removing a song.

import (
	"path/filepath"
	"strings"
	"sync"
)

type undoList struct {
	Unlike []struct {
		Track string `json:"track"`
		URL   string `json:"url"`
	} `json:"sc_unlike"`
	PlaylistRemove []struct {
		On    string `json:"on"`
		List  string `json:"list"`
		Track string `json:"track"`
		URL   string `json:"url"`
	} `json:"playlist_remove"`
}

var undoMu sync.Mutex

func undoDone() map[string]bool {
	d := map[string]bool{}
	loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "undo-done.json"), &d)
	return d
}

func undoTodos() []todo {
	if cfg.Assets == "" {
		return nil
	}
	var u undoList
	if loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "undo.json"), &u) != nil {
		return nil
	}
	done := undoDone()
	var out []todo
	for _, x := range u.Unlike {
		id := "undo:unlike:" + normText(x.Track)
		if !done[id] && x.URL != "" {
			out = append(out, todo{Type: "sc_unlike", ID: id, Track: x.Track, URL: x.URL})
		}
	}
	for _, x := range u.PlaylistRemove {
		id := "undo:pl:" + x.On + ":" + normText(x.List) + ":" + normText(x.Track)
		if !done[id] {
			out = append(out, todo{Type: "playlist_remove", ID: id, Track: x.Track, List: x.List, On: x.On, URL: x.URL})
		}
	}
	return out
}

// undoResult handles the extension's answer for an undo to-do. Returns true when it was one.
func undoResult(typ, id, on, list, track, reason string, ok bool) bool {
	if !strings.HasPrefix(id, "undo:") && !strings.HasPrefix(id, "mv:") {
		return false
	}
	finished := ok || reason == "not_found" || reason == "not_liked" || reason == "not_in_playlist"
	if !finished {
		return true
	}
	undoMu.Lock()
	d := undoDone()
	d[id] = true
	if !cfg.DryRun {
		saveJSON(filepath.Join(cfg.Assets, "_Clean Crate", "undo-done.json"), d)
	}
	undoMu.Unlock()
	if !ok {
		return true
	}
	logLibraryAction(typ+" (undo)", track, on, list, "")
	if typ == "sc_unlike" {
		noteOurRemoval("sc", track)
		// the crate records his mistaken like created ("from soundcloud like") go too
		key := songKey(map[string]any{"q": track})
		parts := strings.SplitN(track, " - ", 2)
		rev := key
		if len(parts) == 2 {
			rev = keyOf(parts[1], parts[0])
		}
		mu.Lock()
		items := currentItems
		mu.Unlock()
		fns := map[string]func(map[string]any){}
		for _, i := range items {
			if str(i["from"]) == "soundcloud like" && (songKey(i) == key || songKey(i) == rev) && i["deleted"] != true && str(i["status"]) != "got" {
				fns[str(i["id"])] = func(i map[string]any) {
					i["deleted"], i["removedWhy"] = true, "liked on SoundCloud by Clean Crate by mistake (undone Dec 4)"
				}
			}
		}
		if len(fns) > 0 {
			saveCrateFn(fns)
		}
	}
	if typ == "playlist_remove" {
		recordPlaylistRemove(on, list, track)
	}
	return true
}

func recordPlaylistRemove(on, list, track string) {
	playlistsMu.Lock()
	defer playlistsMu.Unlock()
	p := filepath.Join(cfg.Assets, "_Clean Crate", "playlists.json")
	var pj map[string]any
	if loadJSON(p, &pj) != nil || pj == nil {
		return
	}
	plat, _ := pj[on].(map[string]any)
	for name, songs := range plat {
		if name != list && "Clean Crate · "+name != list {
			continue
		}
		arr, _ := songs.([]any)
		var keep []any
		for _, s := range arr {
			if normText(str(s)) != normText(track) {
				keep = append(keep, s)
			}
		}
		plat[name] = keep
	}
	if !cfg.DryRun {
		saveJSON(p, pj)
	}
}

func undoneAddSet() map[string]bool {
	out := map[string]bool{}
	var u undoList
	if cfg.Assets == "" || loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "undo.json"), &u) != nil {
		return out
	}
	for _, x := range u.PlaylistRemove {
		out[x.On+"|"+normText(x.Track)] = true
	}
	return out
}
