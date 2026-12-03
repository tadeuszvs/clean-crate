package main

// The companion does the thinking: from the crate + settings it works out exactly which website
// actions are still out of step and writes them to _Clean Crate/engine-todo.json. Whatever does the
// clicking (today the hourly Claude engine, later the Clean Crate browser extension) only follows
// this list — it never has to work anything out itself.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type todo struct {
	Type  string `json:"type"` // apple_add | apple_search | sc_like | sc_unlike | cart_add | collect | free_download | playlist_add
	ID    string `json:"id"`
	Track string `json:"track"`
	URL   string `json:"url,omitempty"`
	Store string `json:"store,omitempty"`
	List  string `json:"playlist,omitempty"` // playlist_add: "Clean Crate · UKG"
	On    string `json:"on,omitempty"`       // playlist_add: apple | sc
	Note  string `json:"note,omitempty"`
	By    string `json:"by,omitempty"` // "extension" while the browser extension is active: the engine skips it
}

var playlistGenre = []struct{ re, name string }{
	{`speed ?garage|bassline|uk ?garage|\bukg\b|2 ?step|garage|\b140\b|grime|newgarage`, "UKG"},
	{`jungle`, "Jungle"},
	{`drum ?(and|&|n|'n') ?bass|\bdnb\b`, "DnB"},
	{`reggaeton|perreo`, "Reggaeton"},
	{`latin|baile|dembow|cumbia`, "Latin"},
	{`hip ?hop|\brap\b|trap|drill`, "Rap"},
	{`house|techno|\btech\b|disco`, "House"},
}

func playlistFor(i map[string]any) string {
	var tags []string
	if t, ok := i["tags"].([]any); ok {
		for _, x := range t {
			tags = append(tags, str(x))
		}
	}
	hay := strings.ToLower(strings.Join(append([]string{str(i["genre"]), str(i["libraryFile"])}, tags...), " "))
	for _, g := range playlistGenre {
		if mustRe(g.re).MatchString(hay) {
			return "Clean Crate · " + g.name
		}
	}
	return ""
}

func prefsOf(items []map[string]any) map[string]any {
	for _, i := range items {
		if str(i["id"]) == "__prefs" {
			if p, ok := i["prefs"].(map[string]any); ok {
				return p
			}
		}
	}
	return map[string]any{"playlists": true}
}

func sub(m map[string]any, k string) map[string]any { v, _ := m[k].(map[string]any); return v }
func set(v any) bool                                { return v != nil && str(v) != "" && v != false }

func buildTodo(items []map[string]any) []todo {
	var out []todo
	P := prefsOf(items)
	inPlaylists := loadPlaylists()
	now := time.Now().UnixMilli()
	week := int64(7 * 24 * time.Hour / time.Millisecond)
	for _, i := range items {
		id, q := str(i["id"]), str(i["q"])
		del := i["deleted"] == true
		kind := str(i["kind"])
		save, saved, cart := sub(i, "save"), sub(i, "saved"), sub(i, "cart")
		if save == nil {
			save = map[string]any{}
		}
		if saved == nil {
			saved = map[string]any{}
		}
		if kind == "libmove" {
			if str(i["status"]) != "approved" {
				continue
			}
			appleOK := i["appleInLibrary"] == true || set(i["appleDoneAt"])
			if !appleOK && set(i["appleUrl"]) {
				out = append(out, todo{Type: "apple_add", ID: id, Track: q, URL: str(i["appleUrl"])})
			} else if appleOK {
				out = append(out, todo{Type: "sc_unlike", ID: id, Track: q, URL: str(i["scUrl"])})
			}
			continue
		}
		if kind != "" || (del && i["cleanedAt"] == nil) {
			continue
		}
		appleDone := set(saved["apple"]) || str(i["from"]) == "apple music playlist"
		// library saves (the app already applied his settings when it set save.apple / save.sc / unlike)
		if set(save["apple"]) && !set(saved["apple"]) {
			out = append(out, todo{Type: "apple_add", ID: id, Track: q, URL: str(save["apple"])})
		}
		if str(i["pushTo"]) == "apple" && !set(i["pushedAt"]) && !set(save["apple"]) {
			if !(strings.Contains(str(i["pushResult"]), "recheck") && now-int64(num(i["updatedAt"])) < week) {
				out = append(out, todo{Type: "apple_search", ID: id, Track: q, Note: "find on Apple Music; else like the artist's own SoundCloud upload"})
			}
		}
		if set(save["sc"]) && !set(save["apple"]) && !set(saved["apple"]) && !set(saved["sc"]) {
			out = append(out, todo{Type: "sc_like", ID: id, Track: q, URL: str(save["sc"])})
		}
		if str(i["pushTo"]) == "soundcloud" && !set(i["pushedAt"]) && !set(save["apple"]) {
			out = append(out, todo{Type: "sc_like", ID: id, Track: q, URL: str(i["pushUrl"])})
		}
		if i["unlike"] == true && appleDone {
			out = append(out, todo{Type: "sc_unlike", ID: id, Track: q, URL: str(i["unlikeUrl"])})
		}
		// carts and purchases
		if cart != nil && !del {
			switch str(cart["status"]) {
			case "queued":
				out = append(out, todo{Type: "cart_add", ID: id, Track: q, URL: str(cart["url"]), Store: str(cart["store"])})
			case "added", "paid":
				out = append(out, todo{Type: "collect", ID: id, Track: q, Store: str(cart["store"])})
			}
		}
		// free downloads that need his logins
		if b := sub(i, "best"); b != nil && !del && str(i["status"]) != "got" && b["free"] == true && i["freeOk"] == true &&
			i["needsYou"] == nil && str(i["note"]) == "" && str(sub(i, "cloud")["result"]) != "filed" {
			out = append(out, todo{Type: "free_download", ID: id, Track: q, URL: str(b["url"])})
		}
		// genre playlists: on the platform where the song lives
		if P["playlists"] != false {
			on := ""
			if appleDone {
				on = "apple"
			} else if set(saved["sc"]) || str(i["from"]) == "soundcloud like" {
				on = "sc"
			}
			if pl := playlistFor(i); on != "" && pl != "" && !inPlaylists[on+"|"+pl+"|"+normText(q)] {
				out = append(out, todo{Type: "playlist_add", ID: id, Track: q, List: pl, On: on})
			}
		}
	}
	order := map[string]int{"apple_add": 0, "apple_search": 1, "sc_unlike": 2, "sc_like": 3, "cart_add": 4, "collect": 5, "free_download": 6, "playlist_add": 7}
	sort.SliceStable(out, func(a, b int) bool { return order[out[a].Type] < order[out[b].Type] })
	return out
}

// loadPlaylists: which songs are already in each Clean Crate playlist (playlists.json, kept by whoever clicks).
func loadPlaylists() map[string]bool {
	have := map[string]bool{}
	var pj map[string]any
	if loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "playlists.json"), &pj) != nil {
		return have
	}
	for _, on := range []string{"apple", "sc"} {
		lists, _ := pj[on].(map[string]any)
		for name, songs := range lists {
			full := name
			if !strings.HasPrefix(name, "Clean Crate") {
				full = "Clean Crate · " + name
			}
			arr, _ := songs.([]any)
			for _, s := range arr {
				have[on+"|"+full+"|"+normText(str(s))] = true
			}
		}
	}
	return have
}

var lastTodo string

func writeTodo(items []map[string]any) int {
	t := buildTodo(items)
	if extensionActive() {
		failed := map[string]bool{} // the extension already tried and failed: leave it to the engine
		for _, i := range items {
			if lt := sub(i, "lastTry"); lt != nil {
				failed[str(i["id"])+"|"+str(lt["type"])] = true
			}
		}
		for k := range t {
			if byExtension(t[k]) && !failed[t[k].ID+"|"+t[k].Type] {
				t[k].By = "extension"
			}
		}
	}
	counts := map[string]int{}
	for _, x := range t {
		counts[x.Type]++
	}
	b, _ := json.MarshalIndent(map[string]any{"at": time.Now().Format(time.RFC3339), "counts": counts,
		"extensionActive": extensionActive(), "extensionTypes": extensionTypes, "todo": t}, "", "  ")
	sig, _ := json.Marshal(map[string]any{"t": t, "x": extensionActive()})
	if string(sig) != lastTodo && !cfg.DryRun {
		p := filepath.Join(cfg.Assets, "_Clean Crate", "engine-todo.json")
		os.MkdirAll(filepath.Dir(p), 0o755)
		if os.WriteFile(p+".tmp", b, 0o644) == nil {
			os.Rename(p+".tmp", p)
			lastTodo = string(sig)
		}
	}
	return len(t)
}
