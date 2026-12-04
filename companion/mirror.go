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
}

const snapV = 3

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

func saveSnap(which string, songs []libSong) {
	saveJSON(snapPath(which), libSnap{At: time.Now().Format(time.RFC3339), V: snapV, Songs: songs})
}

func keyOf(artist, title string) string {
	return songKey(map[string]any{"q": strings.TrimSpace(strings.Trim(artist+" - "+title, " -")), "artist": artist, "title": title})
}

func mirrorID(prefix, key string) string {
	h := sha1.Sum([]byte(key))
	return prefix + hex.EncodeToString(h[:6])
}

// buildMirror compares the latest library reads with the DJ folders. nil when there's nothing to compare yet.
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
	var get, add, unlike []map[string]any
	for k, s := range appleKeys {
		if !inAssets(k) && !inCrate[k] {
			get = append(get, map[string]any{"q": strings.Trim(s.A+" - "+s.T, " -"), "from": "Apple Music", "album": s.Al})
		}
	}
	for k, s := range scKeys {
		if _, inApple := appleKeys[k]; inApple && useApple {
			unlike = append(unlike, map[string]any{"q": strings.Trim(s.A+" - "+s.T, " -"), "url": s.U})
			continue
		}
		if !inAssets(k) && !inCrate[k] {
			get = append(get, map[string]any{"q": strings.Trim(s.A+" - "+s.T, " -"), "from": "SoundCloud likes", "url": s.U})
		}
	}
	for k, rel := range assets {
		_, a := appleKeys[k]
		_, s := scKeys[k]
		if strings.HasPrefix(k, "|") && libTitles[k] { // no artist tag on the file: the title is enough
			a = true
		}
		if !a && !s && (useApple || useSC) {
			parts := strings.SplitN(k, "|", 2)
			base := strings.TrimSuffix(filepath.Base(rel), filepath.Ext(rel))
			add = append(add, map[string]any{"q": base, "file": rel, "key": parts[0] + "|" + parts[1]})
		}
	}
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
		have[str(i["id"])] = true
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
			p := map[string]any{"__create": true, "q": str(m["q"]), "status": "get", "found": "queued", "from": "library check (" + str(m["from"]) + ")", "updatedAt": now}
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
				"libraryFile": str(m["file"]), "save": map[string]any{"apple": u}, "updatedAt": now}
		}
		if !pending {
			done["add"] = approve["add"]
		}
	}
	if set(approve["unlike"]) && str(done["unlike"]) != str(approve["unlike"]) {
		for _, x := range rep["unlike"].([]any) {
			m := x.(map[string]any)
			if str(m["url"]) == "" {
				continue
			}
			id := mirrorID("lu", str(m["url"]))
			if have[id] {
				continue
			}
			// hidden record: the song is in Apple Music; undo the SoundCloud like
			patches[id] = map[string]any{"__create": true, "q": str(m["q"]), "status": "got", "deleted": true, "cleanedAt": now,
				"from": "library check (duplicate)", "saved": map[string]any{"apple": now, "appleNote": "already in Apple Music library"},
				"unlike": true, "unlikeUrl": str(m["url"]), "updatedAt": now}
		}
		done["unlike"] = approve["unlike"]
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
