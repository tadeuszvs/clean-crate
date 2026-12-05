package main

// Local connection for the Clean Crate browser extension. The extension asks for the website
// actions on the to-do list (GET /todo), does them in the user's own signed-in browser, and reports
// each result (POST /result). The companion records results in the crate and recomputes the list.
// Only requests from a browser extension are accepted (web pages can't fake their Origin).

import (
	"fmt"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Actions the extension handles today; the rest stay with the hourly engine until it can.
var extensionTypes = []string{"apple_add", "sc_like", "sc_unlike", "cart_add (Beatport, Bandcamp)", "playlist_add", "library_apple", "library_sc", "free_download", "playlist_remove (SoundCloud)", "library_playlist"}

func byExtension(t todo) bool {
	switch t.Type {
	case "apple_add", "sc_like", "sc_unlike", "playlist_add", "library_apple", "library_sc", "free_download", "playlist_remove", "library_playlist":
		return true
	case "cart_add":
		return t.Store == "Beatport" || t.Store == "Bandcamp"
	}
	return false
}

var (
	crateMu      sync.Mutex
	extMu        sync.Mutex
	extSeen      time.Time
	extNotes     = map[string]string{}
	currentItems []map[string]any
)

func extensionActive() bool {
	extMu.Lock()
	defer extMu.Unlock()
	return time.Since(extSeen) < 15*time.Minute
}

// fromExtension: web pages always send an Origin header on cross-site requests, so any request whose
// Origin is a website is refused. Extensions send their own chrome-extension:// origin, or none at all.
func fromExtension(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return r.Header.Get("Sec-Fetch-Site") != "cross-site" || strings.Contains(r.Header.Get("Sec-Fetch-Dest"), "empty")
	}
	return strings.HasPrefix(o, "chrome-extension://") || strings.HasPrefix(o, "moz-extension://") || strings.HasPrefix(o, "safari-web-extension://")
}

func extensionHandler(w http.ResponseWriter, r *http.Request) bool {
	switch r.URL.Path {
	case "/todo", "/result", "/progress", "/wait", "/control":
	default:
		return false
	}
	if !fromExtension(r) {
		os.WriteFile(filepath.Join(cfg.Assets, "_Clean Crate", "extension-refused.txt"), []byte(time.Now().Format(time.RFC3339)+" "+r.Method+" "+r.URL.Path+
			" origin="+r.Header.Get("Origin")+" site="+r.Header.Get("Sec-Fetch-Site")+" dest="+r.Header.Get("Sec-Fetch-Dest")+" mode="+r.Header.Get("Sec-Fetch-Mode")+"\n"), 0o644)
		http.Error(w, "extensions only", http.StatusForbidden)
		return true
	}
	if o := r.Header.Get("Origin"); o != "" {
		w.Header().Set("Access-Control-Allow-Origin", o)
	}
	w.Header().Set("Access-Control-Allow-Headers", "content-type")
	w.Header().Set("content-type", "application/json")
	if r.Method == http.MethodOptions {
		return true
	}
	extMu.Lock()
	extSeen = time.Now()
	extMu.Unlock()
	if r.URL.Path == "/control" {
		json.NewEncoder(w).Encode(controlState())
		return true
	}
	if r.URL.Path == "/wait" {
		waitForWork(w, r)
		return true
	}
	if r.URL.Path == "/progress" {
		var p struct{ Type, State, Detail string }
		json.NewDecoder(r.Body).Decode(&p)
		if p.Type == "diag" {
			writeDiag(p.Detail)
		} else {
			setReadState(p.Type, p.State, p.Detail)
		}
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	if r.URL.Path == "/todo" {
		mu.Lock()
		items := currentItems
		mu.Unlock()
		var out []todo
		for _, t := range fullTodo(items) {
			if byExtension(t) {
				out = append(out, t)
			}
		}
		// newest extension files waiting in Downloads\Clean Crate Companion\Clean Crate extension
		var man map[string]any
		loadJSON(filepath.Join(cfg.Downloads, "Clean Crate Companion", "Clean Crate extension", "manifest.json"), &man)
		json.NewEncoder(w).Encode(map[string]any{"todo": out, "version": version, "extVersion": str(man["version"])})
		return true
	}
	var res struct {
		ID       string    `json:"id"`
		Type     string    `json:"type"`
		OK       bool      `json:"ok"`
		Created  bool      `json:"created"`
		On       string    `json:"on"`
		Playlist string    `json:"playlist"`
		Track    string    `json:"track"`
		Reason   string    `json:"reason"` // wrong_match | signed_out | owned | not_found | error text
		Price    string    `json:"price"`
		Songs    []libSong `json:"songs"`
		Lists    []libList `json:"lists"`
		Partial  bool      `json:"partial"` // the read stopped early (fewer songs than the page has)
		Total    int       `json:"total"`
	}
	body, _ := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if json.Unmarshal(body, &res) != nil || res.ID == "" {
		http.Error(w, "bad result", 400)
		return true
	}
	if res.Type == "heartbeat" { // what the extension did on its last run: kept in _Clean Crate/extension-log.json
		var runLog []map[string]any
		json.Unmarshal([]byte(res.Reason), &runLog)
		p := filepath.Join(cfg.Assets, "_Clean Crate", "extension-log.json")
		var all []map[string]any
		loadJSON(p, &all)
		all = append(runLog, all...)
		if len(all) > 60 {
			all = all[:60]
		}
		if len(runLog) > 0 {
			saveJSON(p, all)
		}
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	if res.Type == "library_playlist" { // one of his DJ playlists, read (never changed)
		readResult(res.Type, res.OK, res.Reason)
		if res.OK && res.Playlist != "" {
			if saveRead(plSnapName(res.Playlist), res.Songs, res.Partial) {
				writeDiag(fmt.Sprintf("[companion] playlist %s read partly (%d songs): kept with the last read, nothing retired", res.Playlist, len(res.Songs)))
			}
		}
		noteResult(res.Type, res.ID, res.On, res.Playlist, res.Track, res.Reason, "", res.OK)
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	if res.Type == "library_apple" || res.Type == "library_sc" { // a read of his library: kept for the library check
		if res.OK && len(res.Songs) > 0 {
			if saveRead(strings.TrimPrefix(res.Type, "library_"), res.Songs, res.Partial, res.Lists...) {
				writeDiag(fmt.Sprintf("[companion] %s read looks cut short (%d songs): kept with the last read, nothing treated as removed", res.Type, len(res.Songs)))
			}
		}
		readResult(res.Type, res.OK && len(res.Songs) > 0, res.Reason)
		noteResult(res.Type, res.ID, res.On, "", res.Track, res.Reason, "", res.OK)
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	if undoResult(res.Type, res.ID, res.On, res.Playlist, res.Track, res.Reason, res.OK) {
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	noteResult(res.Type, res.ID, res.On, res.Playlist, res.Track, res.Reason, todoURL(res.Type, res.ID, res.On), res.OK)
	if res.OK {
		switch res.Type {
		case "apple_add", "sc_like", "sc_unlike", "playlist_add":
			logLibraryAction(res.Type, res.Track, res.On, res.Playlist, todoURL(res.Type, res.ID, res.On))
		}
		if res.Type == "sc_unlike" {
			noteOurRemoval("sc", res.Track) // Clean Crate's own unlike: not a sign he removed it
		}
	}
	if res.Type == "playlist_add" { // recorded in playlists.json, not in the crate
		if res.OK && res.On != "" && res.Playlist != "" {
			recordPlaylistAdd(res.On, res.Playlist, res.Track, res.Created)
			mu.Lock()
			items := currentItems
			mu.Unlock()
			writeTodo(items)
		}
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	if res.Reason == "signed_out" {
		site := map[string]string{"apple_add": "music.apple.com", "sc_like": "soundcloud.com", "sc_unlike": "soundcloud.com", "cart_add": "the store"}[res.Type]
		addExtensionNote("Sign in to " + site + " in Chrome so Clean Crate can keep your library in step.")
		json.NewEncoder(w).Encode(map[string]any{"ok": true})
		return true
	}
	fn := resultPatch(res.Type, res.OK, res.Reason, res.Price)
	if fn == nil {
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "recorded": false})
		return true
	}
	if res.OK {
		inner := fn
		fn = func(i map[string]any) { inner(i); delete(i, "lastTry") }
	}
	fresh, err := saveCrateFn(map[string]func(map[string]any){res.ID: fn})
	if err != nil {
		http.Error(w, err.Error(), 502)
		return true
	}
	mu.Lock()
	currentItems = fresh
	mu.Unlock()
	writeTodo(fresh)
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "recorded": true})
	return true
}

func subOrNew(i map[string]any, k string) map[string]any {
	m, ok := i[k].(map[string]any)
	if !ok {
		m = map[string]any{}
		i[k] = m
	}
	return m
}

// resultPatch turns one extension result into a change on that crate record (nil = nothing to record).
func resultPatch(typ string, ok bool, reason, price string) func(map[string]any) {
	now := float64(time.Now().UnixMilli())
	switch typ {
	case "apple_add":
		return func(i map[string]any) {
			lib := str(i["kind"]) == "libmove"
			switch {
			case ok && lib:
				i["appleDoneAt"] = now
			case ok:
				subOrNew(i, "saved")["apple"] = now
				if str(i["pushTo"]) != "" && i["pushedAt"] == nil {
					i["pushedAt"], i["pushResult"] = now, "added to Apple Music"
				}
			case reason == "wrong_match" && lib:
				i["status"], i["note"] = "keep", "Apple version differs"
			case reason == "wrong_match":
				subOrNew(i, "save")["apple"] = nil
				subOrNew(i, "saved")["appleNote"] = "wrong match"
			default:
				i["lastTry"] = map[string]any{"at": now, "type": typ, "reason": reason}
			}
		}
	case "sc_like":
		return func(i map[string]any) {
			if !ok {
				if reason == "wrong_match" {
					subOrNew(i, "saved")["scNote"] = "wrong match"
				} else {
					i["lastTry"] = map[string]any{"at": now, "type": typ, "reason": reason}
				}
				return
			}
			subOrNew(i, "saved")["sc"] = now
			if str(i["pushTo"]) == "soundcloud" && i["pushedAt"] == nil {
				i["pushedAt"], i["pushResult"] = now, "liked on SoundCloud"
			}
		}
	case "sc_unlike":
		return func(i map[string]any) {
			if !ok {
				i["lastTry"] = map[string]any{"at": now, "type": typ, "reason": reason}
				return
			}
			if str(i["kind"]) == "libmove" {
				i["status"], i["doneAt"] = "done", now
				return
			}
			s := subOrNew(i, "saved")
			s["sc"], s["scRemovedAt"] = nil, now
			delete(i, "unlike")
			delete(i, "unlikeUrl")
			if str(i["pushResult"]) != "" {
				i["pushResult"] = "added to Apple Music (SoundCloud like removed)"
			}
		}
	case "free_download":
		return func(i map[string]any) {
			u := str(sub(i, "best")["url"])
			switch {
			case ok:
				i["freeDownloadedAt"] = now
			case reason == "gate":
				i["needsYou"] = map[string]any{"step": "Free download behind a follow/repost gate (Clean Crate never follows or reposts for you)", "url": u, "at": now}
			case reason == "needs_email":
				i["needsYou"] = map[string]any{"step": "Free download asks for your email", "url": u, "at": now}
			case reason == "wrong_match":
				i["freeOk"], i["note"] = false, "Free file was a different version"
			case reason == "not_free" || reason == "no_download" || reason == "not_found":
				i["freeOk"], i["note"] = false, "No free download there anymore"
			default:
				i["lastTry"] = map[string]any{"at": now, "type": typ, "reason": reason}
			}
		}
	case "cart_add":
		return func(i map[string]any) {
			c := subOrNew(i, "cart")
			switch {
			case ok:
				c["status"], c["addedAt"] = "added", now
				if str(c["store"]) == "Beatport" {
					c["cartUrl"] = "https://www.beatport.com/cart"
				} else {
					c["cartUrl"] = c["url"]
				}
				if price != "" {
					c["price"] = price
				}
			case reason == "owned":
				c["status"] = "paid"
			case reason == "free":
				c["status"], c["note"] = "failed", "It's a free download on Bandcamp — no need to buy"
			case reason == "wrong_match" || reason == "not_found":
				c["status"], c["note"] = "failed", map[string]string{"wrong_match": "Store page isn't this exact track", "not_found": "Not sold as a single track"}[reason]
			default:
				i["lastTry"] = map[string]any{"at": now, "type": typ, "reason": reason}
			}
		}
	}
	return nil
}

// addExtensionNote puts one line under "## Browser" in needs-you.md (the bell shows it).
func addExtensionNote(line string) {
	extMu.Lock()
	if extNotes[line] != "" {
		extMu.Unlock()
		return
	}
	extNotes[line] = "1"
	extMu.Unlock()
	p := filepath.Join(cfg.Assets, "_Clean Crate", "needs-you.md")
	b, _ := os.ReadFile(p)
	s := string(b)
	if strings.Contains(s, line) {
		return
	}
	s = strings.Replace(s, "- Nothing right now.", "", 1)
	if !strings.Contains(s, "# Needs you") {
		s = "# Needs you\n" + s
	}
	s = strings.TrimRight(s, "\n") + "\n\n## Browser\n- " + line + "\n"
	os.WriteFile(p, []byte(s), 0o644)
}

// todoURL: the page the extension was sent to for this action (for the bell note).
func todoURL(typ, id, on string) string {
	mu.Lock()
	items := currentItems
	mu.Unlock()
	for _, t := range buildTodo(items) {
		if t.Type == typ && t.ID == id && (on == "" || t.On == on) {
			return t.URL
		}
	}
	return ""
}
