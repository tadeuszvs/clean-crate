package main

// Library check ("mirror"): his music libraries should match his DJ folders.
//
//  1. Once a day the extension READS his Apple Music library and SoundCloud likes (never changes them)
//     and hands the lists to the companion (library_apple / library_sc).
//  2. The companion compares them with every song in his DJ folders (main + low-quality):
//       get     — in a library but not in his folders            → offer to add to the crate (download it)
//       add     — in his folders but in no library               → offer to add to Apple Music
//       unlike  — in Apple Music AND liked on SoundCloud (Apple first, one copy) → offer to unlike
//  3. The report goes into the crate as "__mirror" for the app's preview. Nothing changes until he
//     approves a section in the app; then the companion turns the approved section into ordinary crate
//     records, and the usual careful paths (exact song page, exact version, Apple first) do the rest.
//  4. Every library change the extension makes is logged in _Clean Crate/library-actions.csv.

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type libSong struct {
	T  string `json:"t"`
	A  string `json:"a"`
	Al string `json:"al,omitempty"`
	U  string `json:"u,omitempty"`
}

type libSnap struct {
	At    string    `json:"at"`
	V     int       `json:"v"` // read method version: a newer method re-reads right away
	Songs []libSong `json:"songs"`
	Lists []libList `json:"lists,omitempty"` // his playlists (name + page), read from the Apple Music sidebar
	// Partial (Dec 5): this read stopped early (a background read got fewer songs than the page has, or
	// far fewer than the last full read), so the songs are merged with the last read and nothing is
	// treated as removed or retired until a full read
	Partial bool `json:"partial,omitempty"`
}

type libList struct {
	N string `json:"n"`
	U string `json:"u"`
}

const snapV = 4

// "[FREE DL]", "(FREE DOWNLOAD)", "*FREE DL*" and similar tags on SoundCloud titles
var freeTag = regexp.MustCompile(`(?i)[\[\(\*]*\s*free\s*(dl|d/l|download)\s*[\]\)\*]*`)

func snapPath(which string) string { return filepath.Join(dataDir, "library-"+which+".json") }

func loadSnap(which string) (libSnap, bool) {
	var s libSnap
	loadJSON(snapPath(which), &s)
	t, err := time.Parse(time.RFC3339, s.At)
	return s, err == nil && len(s.Songs) > 0 && time.Since(t) < 7*24*time.Hour
}

// snapDue: a fresh read is wanted once a day.
func snapDue(which string) bool {
	var s libSnap
	loadJSON(snapPath(which), &s)
	t, err := time.Parse(time.RFC3339, s.At)
	return err != nil || s.V < snapV || time.Since(t) > 24*time.Hour
}

// saveRead: a library or playlist read from the extension. A read that stopped early is merged with the
// last one instead of replacing it (Dec 5: a background SoundCloud read got 48 of 120 likes).
func saveRead(which string, songs []libSong, partial bool, lists ...libList) bool {
	var prev libSnap
	loadJSON(snapPath(which), &prev)
	if !partial && !strings.HasPrefix(which, "pl-") && len(prev.Songs) > 0 && len(songs)*10 < len(prev.Songs)*9 {
		partial = true // far fewer than the last full read: most likely cut short
	}
	if !partial {
		saveSnap(which, songs, lists...)
		return false
	}
	seen := map[string]bool{}
	var merged []libSong
	for _, s := range append(append([]libSong{}, songs...), prev.Songs...) {
		k := strings.ToLower(s.A + "|" + s.T)
		if !seen[k] {
			seen[k] = true
			merged = append(merged, s)
		}
	}
	if len(lists) == 0 {
		lists = prev.Lists
	}
	saveJSON(snapPath(which), libSnap{At: time.Now().Format(time.RFC3339), V: snapV, Songs: merged, Lists: lists, Partial: true})
	return true
}

func saveSnap(which string, songs []libSong, lists ...libList) {
	var prev libSnap
	loadJSON(snapPath(which), &prev)
	if prev.V == snapV && !strings.HasPrefix(which, "pl-") { // a playlist read never counts as a library removal
		detectRemovals(which, prev.Songs, songs)
	}
	if len(lists) == 0 {
		lists = prev.Lists
	}
	saveJSON(snapPath(which), libSnap{At: time.Now().Format(time.RFC3339), V: snapV, Songs: songs, Lists: lists})
}

// snapKeys: song key -> "Artist - Title" for one library read (same parsing as the library check).
func snapKeys(which string, songs []libSong) map[string]string {
	out := map[string]string{}
	for _, s := range songs {
		a, t := s.A, s.T
		if which == "sc" {
			t = freeTag.ReplaceAllString(t, " ")
			if i := strings.Index(t, " - "); i > 0 {
				a, t = t[:i], t[i+3:]
			}
		}
		out[keyOf(a, t)] = strings.Trim(strings.TrimSpace(a)+" - "+strings.TrimSpace(t), " -")
	}
	return out
}

// Songs he removed from a library himself: in the previous complete read, gone from this one, and not
// something Clean Crate removed. Skipped when a read looks broken (much smaller than the last one).
type removal struct {
	Q     string `json:"q"`
	Where string `json:"where"`
	At    string `json:"at"`
}

func removedPath() string { return filepath.Join(dataDir, "library-removed.json") }
func oursPath() string    { return filepath.Join(dataDir, "our-removals.json") }

// noteOurRemoval: Clean Crate itself took this song out of a library (e.g. a duplicate unlike).
func noteOurRemoval(where, q string) {
	m := map[string]string{}
	loadJSON(oursPath(), &m)
	m[where+"||"+songKey(map[string]any{"q": q})] = time.Now().Format(time.RFC3339)
	saveJSON(oursPath(), m)
}

func detectRemovals(which string, prev, next []libSong) {
	if len(prev) == 0 || len(next)*10 < len(prev)*9 {
		return // first read, or this read is suspiciously small: compare nothing
	}
	pk, nk := snapKeys(which, prev), snapKeys(which, next)
	ours := map[string]string{}
	loadJSON(oursPath(), &ours)
	rem := map[string]removal{}
	loadJSON(removedPath(), &rem)
	where := map[string]string{"apple": "Apple Music", "sc": "SoundCloud likes"}[which]
	for k, q := range pk {
		if _, still := nk[k]; still {
			continue
		}
		if _, byUs := ours[which+"||"+k]; byUs {
			continue
		}
		rem[k] = removal{Q: q, Where: where, At: time.Now().Format(time.RFC3339)}
	}
	// a song that's back in a library isn't removed any more
	for k := range rem {
		if _, back := nk[k]; back {
			delete(rem, k)
		}
	}
	saveJSON(removedPath(), rem)
}

func keyOf(artist, title string) string {
	return songKey(map[string]any{"q": strings.TrimSpace(strings.Trim(artist+" - "+title, " -")), "artist": artist, "title": title})
}

func mirrorID(prefix, key string) string {
	h := sha1.Sum([]byte(key))
	return prefix + hex.EncodeToString(h[:6])
}

// buildMirror compares the latest library reads with the DJ folders. nil when there's nothing to compare yet.
var lastAssetsHas func(string) bool

func buildMirror(items []map[string]any) map[string]any {
	apple, okA := loadSnap("apple")
	scl, okS := loadSnap("sc")
	if !okA && !okS {
		return nil
	}
	mp, _ := func() (map[string]any, bool) {
		for _, i := range items {
			if str(i["id"]) == "__prefs" {
				if p, ok := i["prefs"].(map[string]any); ok {
					if m, ok := p["mirror"].(map[string]any); ok {
						return m, true
					}
				}
			}
		}
		return map[string]any{}, false
	}()
	useApple := okA && mp["apple"] != false
	useSC := okS && mp["sc"] != false

	// songs in his folders (tags from the library check's cache; files it hasn't graded yet use the name)
	cache := map[string]map[string]string{}
	loadJSON(filepath.Join(dataDir, "grades.json"), &cache)
	byRel := map[string][2]string{}
	for k, v := range cache {
		if i := strings.Index(k, "|"); i > 0 {
			byRel[k[:i]] = [2]string{v["a"], v["t"]}
		}
	}
	assets := map[string]string{}      // key -> rel
	assetTitles := map[string]string{} // "|title" for files with no artist tag -> rel
	for _, f := range listLibrary() {
		at, ok := byRel[f.Rel]
		a, t := at[0], at[1]
		if !ok || t == "" {
			base := strings.TrimSuffix(filepath.Base(f.Full), filepath.Ext(f.Full))
			if i := strings.Index(base, " - "); i > 0 {
				a, t = base[:i], base[i+3:]
			} else {
				t = base
			}
		}
		if k := keyOf(a, t); k != "|" {
			assets[k] = f.Rel
			if strings.HasPrefix(k, "|") {
				assetTitles[k] = f.Rel
			}
		}
	}
	inCrate := map[string]bool{}
	for _, i := range items {
		if str(i["kind"]) == "" {
			inCrate[songKey(i)] = true
		}
	}
	appleKeys := map[string]libSong{}
	if useApple {
		for _, s := range apple.Songs {
			appleKeys[keyOf(s.A, s.T)] = s
		}
	}
	scKeys := map[string]libSong{}
	if useSC {
		for _, s := range scl.Songs {
			a, t := s.A, freeTag.ReplaceAllString(s.T, " ")
			if i := strings.Index(t, " - "); i > 0 { // SoundCloud titles often carry "Artist - Title"
				a, t = t[:i], t[i+3:]
			}
			scKeys[keyOf(a, t)] = libSong{T: t, A: a, U: s.U}
		}
	}
	removed := map[string]removal{}
	loadJSON(removedPath(), &removed)
	titleOnly := func(k string) string { return "|" + strings.SplitN(k, "|", 2)[1] }
	inAssets := func(k string) bool {
		if _, ok := assets[k]; ok {
			return true
		}
		_, ok := assetTitles[titleOnly(k)]
		return ok
	}
	libTitles := map[string]bool{}
	for k := range appleKeys {
		libTitles[titleOnly(k)] = true
	}
	for k := range scKeys {
		libTitles[titleOnly(k)] = true
	}
	lastAssetsHas = inAssets
	_, djPicked := djSongs(items) // DJ playlists ticked: those feed the crate on their own, not this list
	var get, add, unlike []map[string]any
	for k, s := range appleKeys {
		if !djPicked && !inAssets(k) && !inCrate[k] {
			get = append(get, map[string]any{"q": strings.Trim(s.A+" - "+s.T, " -"), "from": "Apple Music", "album": s.Al})
		}
	}
	for k, s := range scKeys {
		inApple := false
		if _, ok := appleKeys[k]; ok {
			inApple = true
		} else if parts := strings.SplitN(s.T, " - ", 2); len(parts) == 2 { // "Song - Artist" uploads (Faneto)
			_, a := appleKeys[keyOf(parts[1], parts[0])]
			_, b := appleKeys[keyOf(parts[0], parts[1])]
			inApple = a || b
		}
		if inApple && useApple {
			unlike = append(unlike, map[string]any{"q": strings.Trim(s.A+" - "+s.T, " -"), "url": s.U})
			continue
		}
		if !djPicked && !inAssets(k) && !inCrate[k] {
			get = append(get, map[string]any{"q": strings.Trim(s.A+" - "+s.T, " -"), "from": "SoundCloud likes", "url": s.U})
		}
	}
	// "Add to Apple Music" (Dec 4): only files he actually plays from (in his DJ software's playlists),
	// only songs Apple Music has (checked through the public iTunes search), and nothing that's already in
	// his library under a slightly different name (same title counts as already there).
	djFiles := map[string]bool{}
	if rb := currentRB(items, nil); rb != nil {
		inPl := rbPlaylistsOf(rb)
		tr, _ := rb["tracks"].(map[string]any)
		for name, v := range tr {
			if len(inPl[name]) == 0 {
				continue
			}
			if arr, ok := v.([]any); ok && len(arr) > 5 {
				djFiles[strings.ToLower(filepath.Base(strings.ReplaceAll(str(arr[5]), "\\", "/")))] = true
			}
		}
	}
	for k, rel := range assets {
		_, a := appleKeys[k]
		_, s := scKeys[k]
		if libTitles[titleOnly(k)] { // same title already in a library: treat as there (no doubles)
			a = true
		}
		if !djFiles[strings.ToLower(filepath.Base(strings.ReplaceAll(rel, "\\", "/")))] {
			continue // not in any of his DJ playlists
		}
		if _, gone := removed[k]; gone {
			continue // he took it out of his library himself: don't offer to put it back
		}
		if !a && !s && (useApple || useSC) {
			parts := strings.SplitN(k, "|", 2)
			base := strings.TrimSuffix(filepath.Base(rel), filepath.Ext(rel))
			if u, known := appleLookupURL(base); !known || u == "" {
				continue // still being checked, or Apple Music doesn't have it: not offered
			}
			add = append(add, map[string]any{"q": base, "file": rel, "key": parts[0] + "|" + parts[1]})
		}
	}
	writeCrossref(appleKeys, scKeys, assets, inAssets, items)
	for _, l := range [][]map[string]any{get, add, unlike} {
		sort.Slice(l, func(a, b int) bool { return str(l[a]["q"]) < str(l[b]["q"]) })
	}
	capped := func(l []map[string]any) []any {
		out := []any{}
		for k, x := range l {
			if k >= 400 {
				break
			}
			out = append(out, x)
		}
		return out
	}
	return map[string]any{
		"apple":  map[string]any{"read": okA, "at": apple.At, "songs": len(apple.Songs), "checked": useApple},
		"sc":     map[string]any{"read": okS, "at": scl.At, "songs": len(scl.Songs), "checked": useSC},
		"assets": len(assets),
		"counts": map[string]any{"get": len(get), "add": len(add), "unlike": len(unlike)},
		"get":    capped(get), "add": capped(add), "unlike": capped(unlike),
		"removed": removedList(removed),
		"lists":   appleListNames(apple.Lists),
	}
}

// mirrorPatch: the report for the app (only when it changed), plus any approved section turned into
// crate records. Approval lives on the __mirror record: approve.get / approve.add / approve.unlike = time.
func mirrorPatches(items []map[string]any, patches map[string]map[string]any) {
	rep := buildMirror(items)
	if rep == nil {
		return
	}
	rep["counts"].(map[string]any)["get"] = float64(rep["counts"].(map[string]any)["get"].(int))
	if rr := readReport(items); rr != nil {
		rep["reading"] = rr
	} else {
		rep["reading"] = nil // clear it: the saved record keeps fields that aren't overwritten
	}
	if lastAssetsHas != nil {
		djListPatches(items, lastAssetsHas, patches)
	}
	var cur map[string]any
	for _, i := range items {
		if str(i["id"]) == "__mirror" {
			cur = i
		}
	}
	approve := map[string]any{}
	done := map[string]any{}
	if cur != nil {
		if a, ok := cur["approve"].(map[string]any); ok {
			approve = a
		}
		if d, ok := cur["done"].(map[string]any); ok {
			done = d
		}
	}
	have := map[string]bool{}
	for _, i := range items {
		if i["undone"] == nil {
			have[str(i["id"])] = true // undone in the app: approving again makes it again
		}
	}
	now := time.Now().UnixMilli()
	// approved sections become ordinary crate records (once per approval)
	if set(approve["get"]) && str(done["get"]) != str(approve["get"]) {
		for _, x := range rep["get"].([]any) {
			m := x.(map[string]any)
			id := mirrorID("lg", str(m["q"]))
			if have[id] {
				continue
			}
			p := map[string]any{"__create": true, "q": str(m["q"]), "status": "get", "found": "queued", "from": "library check (" + str(m["from"]) + ")", "updatedAt": now, "deleted": false, "undone": nil}
			if u := str(m["url"]); u != "" {
				p["soundcloud"] = u
			}
			patches[id] = p
		}
		if float64(len(rep["get"].([]any))) >= num(rep["counts"].(map[string]any)["get"]) {
			done["get"] = approve["get"] // all listed; a longer list carries on next round
		}
	}
	if set(approve["add"]) && str(done["add"]) != str(approve["add"]) {
		pending := false
		for _, x := range rep["add"].([]any) {
			m := x.(map[string]any)
			id := mirrorID("la", str(m["file"]))
			if have[id] {
				continue
			}
			u, known := appleLookupURL(str(m["q"]))
			if !known {
				pending = true // still checking Apple Music; next round
				continue
			}
			if u == "" {
				continue // not on Apple Music: stays in the report
			}
			patches[id] = map[string]any{"__create": true, "q": str(m["q"]), "status": "got", "from": "library check (your files)",
				"libraryFile": str(m["file"]), "save": map[string]any{"apple": u}, "updatedAt": now, "deleted": false, "undone": nil}
		}
		if !pending {
			done["add"] = approve["add"]
		}
	}
	// (Dec 4) no approval needed any more: a SoundCloud like of a song that's in his Apple Music library is
	// undone automatically, and only right after a fresh read of both (the check-before-changing rule).
	// One he put back (Undo in the app) is never undone again.
	anyRec := map[string]bool{}
	for _, i := range items {
		anyRec[str(i["id"])] = true
	}
	{
		for _, x := range rep["unlike"].([]any) {
			m := x.(map[string]any)
			if str(m["url"]) == "" {
				continue
			}
			id := mirrorID("lu", str(m["url"]))
			if have[id] || anyRec[id] {
				continue
			}
			// hidden record: the song is in Apple Music; undo the SoundCloud like
			patches[id] = map[string]any{"__create": true, "q": str(m["q"]), "status": "got", "deleted": true, "cleanedAt": now,
				"from": "library check (duplicate)", "saved": map[string]any{"apple": now, "appleNote": "already in Apple Music library"},
				"unlike": true, "unlikeUrl": str(m["url"]), "updatedAt": now, "undone": nil}
		}
	}
	// he removed it from his library and it isn't downloaded: it leaves the crate (downloaded ones stay)
	removed := map[string]removal{}
	loadJSON(removedPath(), &removed)
	for _, i := range items {
		if b, _ := i["deleted"].(bool); b || str(i["kind"]) != "" || str(i["status"]) == "got" || str(i["libraryFile"]) != "" {
			continue
		}
		if r, gone := removed[songKey(i)]; gone {
			patches[str(i["id"])] = map[string]any{"deleted": true, "removedAt": now, "removedWhy": "you removed it from " + r.Where}
		}
	}
	rep["done"] = done
	rep["approve"] = approve
	sig := func(m map[string]any) string {
		c := map[string]any{}
		for k, v := range m {
			if k != "at" && k != "updatedAt" && k != "id" && k != "added" {
				c[k] = v
			}
		}
		return string(mustJSON(c))
	}
	newRec := map[string]any{"kind": "mirror", "deleted": true, "q": "(library check)"}
	for k, v := range rep {
		newRec[k] = v
	}
	if cur == nil || sig(cur) != sig(newRec) {
		newRec["__create"] = true
		newRec["at"] = time.Now().Format(time.RFC3339)
		patches["__mirror"] = newRec
	}
}

// logLibraryAction keeps every change made to his libraries (what, when, where) for checking and undo.
func logLibraryAction(typ, track, on, playlist, url string) {
	if cfg.DryRun {
		return
	}
	appendText(filepath.Join(cfg.Assets, "_Clean Crate", "library-actions.csv"),
		csvLine([]string{time.Now().Format(time.RFC3339), typ, on, playlist, track, url}))
}

func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

func removedList(rem map[string]removal) []any {
	out := []any{}
	for _, r := range rem {
		out = append(out, map[string]any{"q": r.Q, "where": r.Where, "at": r.At})
	}
	sort.Slice(out, func(a, b int) bool { return str(out[a].(map[string]any)["at"]) > str(out[b].(map[string]any)["at"]) })
	if len(out) > 200 {
		out = out[:200]
	}
	return out
}

func appleListNames(l []libList) []any {
	out := []any{}
	for _, x := range l {
		out = append(out, x.N)
	}
	return out
}

// writeCrossref: the master cross-reference, one line per song, in _Clean Crate/cross-reference.txt
// (readable) — which of his libraries and his DJ folders each song is in. Rewritten only when it changes.
func writeCrossref(apple, sc map[string]libSong, assets map[string]string, inAssets func(string) bool, items []map[string]any) {
	if cfg.Assets == "" {
		return
	}
	dj, _ := djSongs(items)
	names := map[string]string{}
	for k, s := range apple {
		names[k] = strings.Trim(s.A+" - "+s.T, " -")
	}
	for k, s := range sc {
		if names[k] == "" {
			names[k] = strings.Trim(s.A+" - "+s.T, " -")
		}
	}
	for k, rel := range assets {
		if names[k] == "" {
			names[k] = strings.TrimSuffix(filepath.Base(rel), filepath.Ext(rel))
		}
	}
	keys := make([]string, 0, len(names))
	for k := range names {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(a, b int) bool { return strings.ToLower(names[keys[a]]) < strings.ToLower(names[keys[b]]) })
	mark := func(b bool, s string) string {
		if b {
			return s
		}
		return strings.Repeat(" ", len(s))
	}
	var b strings.Builder
	b.WriteString("Clean Crate cross-reference: every song in your Apple Music library, SoundCloud likes and DJ folders.\n")
	b.WriteString("APPLE = in Apple Music · SC = liked on SoundCloud · FILE = in your DJ folders · DJ = in a DJ playlist you ticked\n\n")
	n := map[string]int{}
	for _, k := range keys {
		_, a := apple[k]
		_, s := sc[k]
		f := inAssets(k)
		_, d := dj[k]
		for tag, on := range map[string]bool{"apple": a, "sc": s, "file": f, "dj": d} {
			if on {
				n[tag]++
			}
		}
		b.WriteString(mark(a, "APPLE") + " " + mark(s, "SC") + " " + mark(f, "FILE") + " " + mark(d, "DJ") + "  " + names[k] + "\n")
	}
	head := fmt.Sprintf("%d songs · %d in Apple Music · %d liked on SoundCloud · %d in your DJ folders · %d in DJ playlists\n", len(keys), n["apple"], n["sc"], n["file"], n["dj"])
	out := head + b.String()
	p := filepath.Join(cfg.Assets, "_Clean Crate", "cross-reference.txt")
	if old, err := os.ReadFile(p); err == nil && string(old) == out {
		return
	}
	if !cfg.DryRun {
		os.WriteFile(p, []byte(out), 0o644)
	}
}
