package main

// The companion does the thinking: from the crate + settings it works out exactly which website
// actions are still out of step and writes them to _Clean Crate/engine-todo.json. Whatever does the
// clicking (today the hourly Claude engine, later the Clean Crate browser extension) only follows
// this list — it never has to work anything out itself.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

type todo struct {
	Type    string `json:"type"` // apple_add | apple_search | sc_like | sc_unlike | cart_add | collect | free_download | playlist_add
	ID      string `json:"id"`
	Track   string `json:"track"`
	URL     string `json:"url,omitempty"`
	Store   string `json:"store,omitempty"`
	List    string `json:"playlist,omitempty"` // playlist_add: "Clean Crate · UKG"
	On      string `json:"on,omitempty"`       // playlist_add: apple | sc
	Note    string `json:"note,omitempty"`
	By      string `json:"by,omitempty"` // "extension" while the browser extension is active: the engine skips it
	Private bool   `json:"private,omitempty"`
	Exists  bool   `json:"exists,omitempty"` // playlist_add: the playlist was created already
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
	inPlaylists, createdPlaylists := loadPlaylists()
	now := time.Now().UnixMilli()
	appleSongs := map[string]bool{} // songs already in his Apple Music library, by song key (any record)
	for _, i := range items {
		if str(i["kind"]) == "" && (set(sub(i, "saved")["apple"]) || str(i["from"]) == "apple music playlist") {
			appleSongs[songKey(i)] = true
		}
	}
	// and everything in his actual Apple Music library (the daily read), so "Apple first" covers his whole library
	appleFirst := true
	if o, ok := P["order"].([]any); ok && len(o) > 0 && str(o[0]) != "apple" {
		appleFirst = false
	}
	if k, ok := P["keep"].(map[string]any); ok && k["apple"] == false {
		appleFirst = false
	}
	inPreferred := preferredIndex(items, appleSongs, appleFirst)
	gctx := newGenreCtx(items)
	plan := &plPlan{approvals: playlistApprovals()}
	defer plan.write()
	defer rhythmTick()
	undoneAdds := undoneAddSet() // songs he had taken back out of a Clean Crate playlist: never added again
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
		// streaming-only tracks from his DJ software are wanted as FILES, not as library or playlist saves
		// (Dec 3: Pipe Down, Get Down Tonight… were added to his Apple Music library and scrambled Recently Added)
		if str(i["streaming"]) != "" {
			continue
		}
		// THE GATEKEEPER (Dec 4): a song already in his preferred library is never added, liked or
		// playlisted anywhere else. It can still be found for a high-quality download (below).
		// SoundCloud uploads are often titled "Song - Artist": check the other way round too (Faneto, Dec 4)
		inPref := inPreferred(songKey(i)) || inPreferred(keyOf(itemTitle(i), itemArtist(i)))
		appleDone := set(saved["apple"]) || str(i["from"]) == "apple music playlist"
		// library saves (the app already applied his settings when it set save.apple / save.sc / unlike)
		if set(save["apple"]) && !set(saved["apple"]) && !inPref {
			out = append(out, todo{Type: "apple_add", ID: id, Track: q, URL: str(save["apple"])})
		}
		// "push to Apple Music": the companion finds the exact song on Apple Music itself (no Claude run
		// needed); not there -> the artist's own SoundCloud upload gets liked instead
		if str(i["pushTo"]) == "apple" && !set(i["pushedAt"]) && !set(save["apple"]) && !set(saved["apple"]) && !inPref {
			if au, known := appleLookupURL(q); known {
				if au != "" {
					out = append(out, todo{Type: "apple_add", ID: id, Track: q, URL: au})
				} else if u := songURL(i, "sc"); u != "" && !set(saved["sc"]) {
					out = append(out, todo{Type: "sc_like", ID: id, Track: q, URL: u})
				}
			}
		}
		// a SoundCloud like only when the exact song isn't on Apple Music (Apple first) and isn't already
		// in his Apple library under another record
		scLike := func(u string) {
			if inPref {
				return
			}
			if appleFirst {
				if appleSongs[songKey(i)] {
					return
				}
				au, known := appleLookupURL(q)
				if !known {
					return // still checking Apple Music: decide next round
				}
				if au != "" {
					out = append(out, todo{Type: "apple_add", ID: id, Track: q, URL: au})
					return
				}
			}
			out = append(out, todo{Type: "sc_like", ID: id, Track: q, URL: u})
		}
		if set(save["sc"]) && !set(save["apple"]) && !set(saved["apple"]) && !set(saved["sc"]) {
			scLike(str(save["sc"]))
		}
		if str(i["pushTo"]) == "soundcloud" && !set(i["pushedAt"]) && !set(save["apple"]) {
			scLike(str(i["pushUrl"]))
		}
		// liked on SoundCloud but the same song is in his Apple library under another record: unlike it
		if appleFirst && set(saved["sc"]) && !set(saved["apple"]) && appleSongs[songKey(i)] && i["unlike"] != true {
			if u := str(save["sc"]); u != "" {
				out = append(out, todo{Type: "sc_unlike", ID: id, Track: q, URL: u})
			}
		}
		if i["unlike"] == true && appleDone {
			out = append(out, todo{Type: "sc_unlike", ID: id, Track: q, URL: str(i["unlikeUrl"])})
		}
		// carts and purchases
		if cart != nil && !del {
			switch str(cart["status"]) {
			case "queued":
				out = append(out, todo{Type: "cart_add", ID: id, Track: q, URL: str(cart["url"]), Store: str(cart["store"])})
			}
			// paid purchases: he downloads them from the store (Beatport library / Bandcamp link) and the
			// companion files them from Downloads, as with any download
		}
		// free downloads that need his logins
		if b := sub(i, "best"); b != nil && !del && str(i["status"]) != "got" && b["free"] == true && i["freeOk"] == true &&
			i["needsYou"] == nil && str(i["note"]) == "" && str(sub(i, "cloud")["result"]) != "filed" &&
			now-int64(num(i["freeDownloadedAt"])) > 24*3600*1000 && // downloaded: give the companion a day to file it
			!smartLinkRe.MatchString(str(b["url"])) { // a smart link only points to stores: not a free file
			out = append(out, todo{Type: "free_download", ID: id, Track: q, URL: str(b["url"])})
		}
		// genre playlists: on the platform where the song lives
		if P["playlists"] != false {
			on := ""
			if appleDone {
				on = "apple"
			} else if (set(saved["sc"]) || str(i["from"]) == "soundcloud like") && !inPref {
				on = "sc" // never a SoundCloud playlist for a song that lives in his Apple Music library
			}
			pl := gctx.playlistFor(i)
			// already in a different Clean Crate playlist on that platform: a move (shown to him first),
			// only on a strong clue; otherwise it stays where it is and isn't added anywhere else
			inSome := ""
			for full := range createdPlaylists {
				if parts := strings.SplitN(full, "|", 2); parts[0] == on && inPlaylists[full+"|"+normText(q)] {
					inSome = parts[1]
				}
			}
			if inSome != "" && inSome != pl {
				if strong := gctx.strongFor(i); strong != "" {
					pl = strong
				} else if !(plan.ok(on, pl, q) && !plan.approvals["*"]) { // a move he approved line by line still goes
					pl = inSome
				}
			}
			if on != "" && pl != "" {
				for full := range createdPlaylists {
					parts := strings.SplitN(full, "|", 2)
					if parts[0] != on || parts[1] == pl || !inPlaylists[full+"|"+normText(q)] {
						continue
					}
					plan.moves = append(plan.moves, plMove{On: on, From: parts[1], To: pl, Track: q})
					if plan.ok(on, pl, q) && on == "sc" {
						if u := songURL(i, "sc"); u != "" {
							out = append(out, todo{Type: "playlist_remove", ID: "mv:" + on + ":" + normText(parts[1]) + ":" + normText(q), Track: q, List: parts[1], On: on, URL: u})
						}
					}
				}
			}
			if on != "" && pl != "" && !inPlaylists[on+"|"+pl+"|"+normText(q)] && !undoneAdds[on+"|"+normText(q)] {
				u := songURL(i, on)
				if u == "" && on == "apple" {
					u, _ = appleLookupURL(q) // looked up in the background; listed once found
				}
				if u != "" {
					plan.adds = append(plan.adds, plMove{On: on, To: pl, Track: q})
					if plan.ok(on, pl, q) {
						out = append(out, todo{Type: "playlist_add", ID: id, Track: q, List: pl, On: on, URL: u,
							Private: P["privatePlaylists"] != false, Exists: createdPlaylists[on+"|"+pl]})
					}
				}
			}
		}
	}
	out = append(out, undoTodos()...)
	order := map[string]int{"playlist_remove": -1, "apple_add": 0, "apple_search": 1, "sc_unlike": 2, "sc_like": 3, "cart_add": 4, "collect": 5, "free_download": 6, "playlist_add": 7}
	sort.SliceStable(out, func(a, b int) bool { return order[out[a].Type] < order[out[b].Type] })
	return out
}

// loadPlaylists: which songs are already in each Clean Crate playlist (playlists.json, kept by whoever clicks).
func loadPlaylists() (map[string]bool, map[string]bool) {
	have, created := map[string]bool{}, map[string]bool{}
	var pj map[string]any
	if loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "playlists.json"), &pj) != nil {
		return have, created
	}
	if c, ok := pj["created"].(map[string]any); ok {
		for on, lists := range c {
			if m, ok := lists.(map[string]any); ok {
				for name := range m {
					created[on+"|"+name] = true
				}
			}
		}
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
				created[on+"|"+full] = true
			}
		}
	}
	return have, created
}

var playlistsMu sync.Mutex

// recordPlaylistAdd notes a song added to one of the app's playlists in playlists.json.
func recordPlaylistAdd(on, list, track string, created bool) {
	playlistsMu.Lock()
	defer playlistsMu.Unlock()
	p := filepath.Join(cfg.Assets, "_Clean Crate", "playlists.json")
	var pj map[string]any
	loadJSON(p, &pj)
	if pj == nil {
		pj = map[string]any{}
	}
	plat, _ := pj[on].(map[string]any)
	if plat == nil {
		plat = map[string]any{}
		pj[on] = plat
	}
	songs, _ := plat[list].([]any)
	for _, s := range songs {
		if normText(str(s)) == normText(track) {
			return
		}
	}
	plat[list] = append([]any{track}, songs...) // newest first
	if created {
		c, _ := pj["created"].(map[string]any)
		if c == nil {
			c = map[string]any{}
			pj["created"] = c
		}
		m, _ := c[on].(map[string]any)
		if m == nil {
			m = map[string]any{}
			c[on] = m
		}
		m[list] = time.Now().Format(time.RFC3339)
	}
	saveJSON(p, pj)
}

var lastTodo string

func writeTodo(items []map[string]any) int {
	t := fullTodo(items)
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

// songURL: the song's own page on that platform (Apple Music song page / SoundCloud track page).
func songURL(i map[string]any, on string) string {
	save := sub(i, "save")
	var cands []string
	if save != nil {
		cands = append(cands, str(save[on]))
	}
	if srcs, ok := i["sources"].([]any); ok {
		for _, s := range srcs {
			m, _ := s.(map[string]any)
			st := strings.ToLower(str(m["store"]))
			if (on == "apple" && (strings.Contains(st, "apple") || strings.Contains(st, "itunes"))) || (on == "sc" && strings.Contains(st, "soundcloud")) {
				cands = append(cands, str(m["url"]))
			}
		}
	}
	if on == "sc" {
		cands = append(cands, str(i["soundcloud"]), str(i["url"]), str(i["pushUrl"]), str(i["unlikeUrl"]))
	} else {
		cands = append(cands, str(i["appleUrl"]), str(i["url"]))
	}
	for _, c := range cands {
		if (on == "apple" && strings.Contains(c, "music.apple.com/")) || (on == "sc" && mustRe(`^https://(www\.)?soundcloud\.com/[^/]+/[^/?#]+`).MatchString(c)) {
			return c
		}
	}
	return ""
}

// songKey: the same song across records — first artist + title without feat./prod. tails, version words kept.
func songKey(i map[string]any) string {
	t := itemTitle(i)
	t = regexp.MustCompile(`(?i)[\(\[]\s*(feat|ft|prod|with)\b[^\)\]]*[\)\]]`).ReplaceAllString(t, " ")
	t = regexp.MustCompile(`(?i)\b(feat|ft|prod)\b.*$`).ReplaceAllString(t, " ")
	a := strings.Fields(normText(strings.Split(regexp.MustCompile(`(?i),|&| x | / |feat\.?|ft\.?`).Split(itemArtist(i), 2)[0], " ")[0]))
	first := ""
	if len(a) > 0 {
		first = a[0]
	}
	return first + "|" + normText(t)
}

// fullTodo: the one list everyone works from (the extension's /todo and engine-todo.json):
// what's out of step, minus what keeps failing (that's in the bell), plus the daily library reads.
func fullTodo(items []map[string]any) []todo {
	all := buildTodo(items)
	t := all[:0:0]
	failMu.Lock()
	fails := loadFails()
	failMu.Unlock()
	for _, x := range all {
		if r := fails[failKey(x.Type, x.ID, x.On)]; r == nil || r.N < giveUpAfter {
			t = append(t, x)
		}
	}
	t = append(t, djPlaylistTodos(items)...)
	// Check before changing (Dec 4): nothing in his libraries is changed unless both libraries were read
	// (and the cross-reference rebuilt) in the last 3 hours, and after any "Read my libraries now" tap.
	// Otherwise the changes wait and fresh reads go first.
	readNow := readNowAt(items)
	stale := func(which string) bool {
		at := snapTime(which)
		return at.IsZero() || time.Since(at) > 3*time.Hour || at.Before(readNow)
	}
	var reads, rest []todo
	held := 0
	for _, x := range t {
		if libraryChange[x.Type] && (stale("apple") || stale("sc")) {
			held++
			continue
		}
		rest = append(rest, x)
	}
	stopped := !readStopTime().IsZero() && time.Since(readStopTime()) < 15*time.Minute // he pressed Stop: no reads for a bit
	needRead := func(which string) bool {
		return !stopped && (snapDue(which) || (held > 0 && stale(which)) || snapTime(which).Before(readNow))
	}
	if needRead("apple") {
		reads = append(reads, todo{Type: "library_apple", ID: "__library_apple", Track: "Apple Music library (read only)", On: "apple", URL: "https://music.apple.com/us/library/songs"})
	}
	if needRead("sc") {
		reads = append(reads, todo{Type: "library_sc", ID: "__library_sc", Track: "SoundCloud likes (read only)", On: "sc", URL: "https://soundcloud.com/you/likes"})
	}
	heldForRead = held
	return append(reads, rest...)
}

var heldForRead int

// the to-dos that change his libraries (everything else only reads, prices or downloads)
var libraryChange = map[string]bool{"apple_add": true, "sc_like": true, "sc_unlike": true, "playlist_add": true, "playlist_remove": true}

func snapTime(which string) time.Time {
	var s libSnap
	loadJSON(snapPath(which), &s)
	t, _ := time.Parse(time.RFC3339, s.At)
	return t
}

func readNowAt(items []map[string]any) time.Time {
	for _, i := range items {
		if str(i["id"]) == "__prefs" {
			p, _ := i["prefs"].(map[string]any)
			if ms := num(p["readNowAt"]); ms > 0 && ms < float64(time.Now().Add(time.Hour).UnixMilli()) {
				t := time.UnixMilli(int64(ms))
				if st := signalTime(); st.After(t) {
					t = st // a tap the quick check saw before the crate caught up
				}
				if stop := readStopTime(); !stop.Before(t) || num(p["readStopAt"]) >= float64(t.UnixMilli()) {
					return time.Time{} // he pressed Stop after tapping: nothing to read
				}
				return t
			}
		}
	}
	return time.Time{}
}

var smartLinkRe = regexp.MustCompile(`(?i)(^|//|\.)(ffm\.to|smarturl\.it|fanlink\.to|lnk\.to|linktr\.ee|show\.co|found\.ee|song\.link|odesli\.co|distrokid\.com|hypeurl\.co|orcd\.co|ditto\.fm|onerpm\.link)/`)

// preferredIndex: every song already in his preferred library (Apple Music by default): the latest read of
// that library plus records already saved there. The gatekeeper asks it before any library change.
func preferredIndex(items []map[string]any, appleSongs map[string]bool, appleFirst bool) func(string) bool {
	have := map[string]bool{}
	which := "sc"
	if appleFirst {
		which = "apple"
		for k := range appleSongs {
			have[k] = true
		}
	} else {
		for _, i := range items {
			if str(i["kind"]) == "" && (set(sub(i, "saved")["sc"]) || str(i["from"]) == "soundcloud like") {
				have[songKey(i)] = true
			}
		}
	}
	if snap, ok := loadSnap(which); ok {
		for k := range snapKeys(which, snap.Songs) {
			have[k] = true
		}
	}
	return func(k string) bool { return have[k] }
}
