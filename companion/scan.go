package main

// Weekly library check, done by the companion (used to be Claude + Python scripts):
//  1. Grade every audio file in Rekordbox Assets and Rekordbox Assets BADQUALITY (cached by path/size/time).
//  2. Crate tracks already in the library → libraryFile + libraryGrade (good/fine → in library).
//  3. Low-quality files with no good copy → added to the crate as upgrades to buy.
//  4. A BADQUALITY file whose same song & version has a good/fine copy in Rekordbox Assets → Recycle Bin.
// Runs in the background once a week; never blocks filing downloads.

import (
	"crypto/sha1"
	"encoding/hex"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type libFile struct {
	Rel    string // "UKG/Artist - Title.mp3" or "BADQUALITY/UKG BADQUALITY/x.mp3"
	Full   string
	Bad    bool
	Artist string
	Title  string
	Grade  string
}

var scanMu sync.Mutex

func scanDue() bool {
	var s map[string]any
	loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "engine-state.json"), &s)
	if tr, err := time.Parse(time.RFC3339, str(s["lastScanTry"])); err == nil && time.Since(tr) < time.Hour {
		return false // a failed attempt: wait an hour before trying again
	}
	t, err := time.Parse(time.RFC3339, str(s["lastLibraryCheck"]))
	return err != nil || time.Since(t) > 7*24*time.Hour
}

func startWeeklyScan() {
	if !scanMu.TryLock() {
		return
	}
	go func() {
		defer scanMu.Unlock()
		if err := weeklyScan(); err != nil {
			log.Println("weekly scan:", err)
			p := filepath.Join(cfg.Assets, "_Clean Crate", "engine-state.json")
			var s map[string]any
			loadJSON(p, &s)
			if s == nil {
				s = map[string]any{}
			}
			s["lastScanTry"], s["lastScanError"] = time.Now().Format(time.RFC3339), err.Error()
			saveJSON(p, s)
		}
	}()
}

func listLibrary() []libFile {
	var out []libFile
	walk := func(root, prefix string, bad bool) {
		if root == "" {
			return
		}
		filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil // unreadable folder (e.g. not downloaded from Drive yet): skip
			}
			if d.IsDir() {
				if strings.HasPrefix(d.Name(), "_") || strings.HasPrefix(d.Name(), ".") {
					return filepath.SkipDir
				}
				return nil
			}
			if !audioExt.MatchString(d.Name()) {
				return nil
			}
			rel, _ := filepath.Rel(root, p)
			out = append(out, libFile{Rel: prefix + filepath.ToSlash(rel), Full: p, Bad: bad})
			return nil
		})
	}
	walk(cfg.Assets, "", false)
	walk(cfg.Bad, "BADQUALITY/", true)
	return out
}

func gradeCached(f *libFile, cache map[string]map[string]string) {
	fi, err := os.Stat(f.Full)
	if err != nil {
		return
	}
	key := f.Rel + "|" + itoa64(fi.Size()) + "|" + itoa64(fi.ModTime().Unix())
	if c, ok := cache[key]; ok {
		f.Grade, f.Artist, f.Title = c["g"], c["a"], c["t"]
		return
	}
	g, p, err := gradeFile(f.Full)
	if err != nil {
		cache[key] = map[string]string{"g": "", "a": "", "t": ""}
		return
	}
	f.Grade = g.Grade
	f.Artist, f.Title = p.Artist, p.Title
	base := strings.TrimSuffix(filepath.Base(f.Full), filepath.Ext(f.Full))
	if k := strings.Index(base, " - "); k > 0 && (f.Artist == "" || f.Title == "") {
		f.Artist, f.Title = strings.TrimSpace(base[:k]), strings.TrimSpace(base[k+3:])
	}
	if f.Title == "" {
		f.Title = base
	}
	cache[key] = map[string]string{"g": f.Grade, "a": f.Artist, "t": f.Title}
}

func sameSong(a, b libFile) bool {
	if normText(a.Title) == "" || normText(a.Title) != normText(b.Title) {
		return false
	}
	aa, ba := words(strings.TrimSpace(artistSep.Split(a.Artist, -1)[0]), nil), words(strings.TrimSpace(artistSep.Split(b.Artist, -1)[0]), nil)
	return len(aa) == 0 || len(ba) == 0 || hasAll(normText(b.Artist), aa) || hasAll(normText(a.Artist), ba)
}

func weeklyScan() error {
	files := listLibrary()
	cachePath := filepath.Join(dataDir, "grades.json")
	cache := map[string]map[string]string{}
	loadJSON(cachePath, &cache)
	for k := range files {
		gradeCached(&files[k], cache)
		if k%50 == 49 {
			saveJSON(cachePath, cache)
		}
	}
	saveJSON(cachePath, cache)

	_, items, err := getCrate()
	if err != nil {
		return err
	}
	good := map[int]bool{}
	for k, f := range files {
		if f.Grade == "good" || f.Grade == "fine" {
			good[k] = true
		}
	}
	fns := map[string]func(map[string]any){}
	// 2. crate tracks found in the library
	known := map[string]bool{}
	for _, i := range items {
		if lf := str(i["libraryFile"]); lf != "" {
			known[lf] = true
		}
	}
	for _, i := range items {
		if !wanted(i) || str(i["kind"]) != "" || str(i["libraryFile"]) != "" {
			continue
		}
		best, bestK := 0, -1
		for k, f := range files {
			if f.Bad && good[k] {
				continue
			}
			s := matchScore(i, Probe{Title: f.Title, Artist: f.Artist}, f.Full)
			if s > best || (s == best && s > 0 && bestK >= 0 && good[k] && !good[bestK]) {
				best, bestK = s, k
			}
		}
		if bestK < 0 {
			continue
		}
		f := files[bestK]
		known[f.Rel] = true
		fns[str(i["id"])] = func(m map[string]any) {
			m["libraryFile"], m["libraryGrade"] = f.Rel, f.Grade
			if f.Grade == "good" || f.Grade == "fine" {
				m["status"] = "got"
			} else {
				m["from"], m["file"] = "upgrade", f.Rel
			}
		}
	}
	// 3. low files, and everything in BADQUALITY, not in the crate and with no good copy
	// in the main library → upgrades to buy
	var newItems []map[string]any
	now := float64(time.Now().UnixMilli())
	added := []libFile{}
	for k, f := range files {
		if (f.Grade != "low" && !f.Bad) || known[f.Rel] {
			continue
		}
		// one upgrade per song: skip songs already in the crate (any state) or already added this run
		inCrate := false
		for _, i := range items {
			if b, _ := i["deleted"].(bool); !b && matchScore(i, Probe{Title: f.Title, Artist: f.Artist}, f.Full) > 0 {
				inCrate = true
				break
			}
		}
		for _, a := range added {
			if sameSong(f, a) {
				inCrate = true
				break
			}
		}
		if inCrate {
			continue
		}
		hasGood := false
		for j := range files {
			if j != k && good[j] && !files[j].Bad && sameSong(f, files[j]) {
				hasGood = true
				break
			}
		}
		if hasGood {
			continue
		}
		h := sha1.Sum([]byte(f.Rel))
		q := strings.TrimSpace(strings.Trim(f.Artist+" - "+f.Title, " -"))
		added = append(added, f)
		newItems = append(newItems, map[string]any{"id": "up" + hex.EncodeToString(h[:6]), "q": q, "artist": f.Artist, "title": f.Title,
			"status": "get", "found": "queued", "from": "upgrade", "file": f.Rel, "libraryFile": f.Rel, "libraryGrade": "low",
			"genre": genreHint(f.Rel), "added": now, "updatedAt": now})
		_ = k
	}
	// 3b. tidy duplicates an earlier scan added: an upgrade record ("up…") for a song that already has
	// another record in the crate is removed (its low-quality file is noted on the record that stays)
	byQ := map[string][]map[string]any{}
	for _, i := range items {
		if b, _ := i["deleted"].(bool); b || str(i["kind"]) != "" {
			continue
		}
		if q := normText(str(i["q"])); q != "" {
			byQ[q] = append(byQ[q], i)
		}
	}
	for _, group := range byQ {
		if len(group) < 2 {
			continue
		}
		keep := group[0]
		for _, i := range group {
			if !strings.HasPrefix(str(i["id"]), "up") {
				keep = i
				break
			}
		}
		lowFile := ""
		for _, i := range group {
			if str(i["id"]) == str(keep["id"]) || !strings.HasPrefix(str(i["id"]), "up") {
				continue
			}
			if lowFile == "" {
				lowFile = str(i["libraryFile"])
			}
			fns[str(i["id"])] = func(m map[string]any) { m["deleted"] = true; m["mergedInto"] = str(keep["id"]) }
		}
		if lowFile != "" && str(keep["libraryFile"]) == "" && fns[str(keep["id"])] == nil {
			fns[str(keep["id"])] = func(m map[string]any) {
				m["libraryFile"], m["libraryGrade"] = lowFile, "low"
				if str(m["status"]) != "got" {
					m["from"], m["file"] = "upgrade", lowFile
				}
			}
		}
	}
	// 3c. deleted records keep only what sync and "already have it" checks need (store lookups are the bulk)
	for _, i := range items {
		if b, _ := i["deleted"].(bool); !b || str(i["kind"]) != "" || fns[str(i["id"])] != nil {
			continue
		}
		heavy := false
		for _, k := range []string{"sources", "best", "cover", "lead"} {
			if _, ok := i[k]; ok {
				heavy = true
			}
		}
		if heavy {
			fns[str(i["id"])] = func(m map[string]any) {
				for _, k := range []string{"sources", "best", "cover", "lead"} {
					delete(m, k)
				}
			}
		}
	}
	// 4. BADQUALITY duplicates of a good/fine song in the main library
	day := time.Now().Format("2006-01-02")
	for _, f := range files {
		if !f.Bad {
			continue
		}
		for j, g := range files {
			if !g.Bad && good[j] && sameSong(f, g) && strings.Join(versionRe.FindAllString(normText(f.Title), -1), ",") == strings.Join(versionRe.FindAllString(normText(g.Title), -1), ",") {
				if !cfg.DryRun && recycle(f.Full) == nil {
					appendText(filepath.Join(cfg.Assets, "_Clean Crate", "dupes-removed.csv"), csvLine([]string{day, f.Rel, g.Rel}))
				}
				break
			}
		}
	}
	if len(fns) > 0 || len(newItems) > 0 {
		if err := saveCrateAdd(fns, newItems); err != nil {
			return err
		}
	}
	saveJSON(filepath.Join(cfg.Assets, "_Clean Crate", "engine-state.json"), map[string]any{"lastLibraryCheck": time.Now().Format(time.RFC3339), "by": "companion", "files": len(files), "matched": len(fns), "newUpgrades": len(newItems)})
	log.Println("weekly scan:", len(files), "files,", len(fns), "matched,", len(newItems), "new upgrades")
	return nil
}

func genreHint(rel string) any {
	l := strings.ToLower(rel)
	switch {
	case strings.Contains(l, "ukg") || strings.Contains(l, "garage"):
		return "uk garage"
	case strings.Contains(l, "jungle"):
		return "jungle"
	case strings.Contains(l, "dnb"):
		return "drum and bass"
	case strings.Contains(l, "house"):
		return "house"
	case strings.Contains(l, "reggaeton"):
		return "reggaeton"
	case strings.Contains(l, "latin"):
		return "latin"
	case strings.Contains(l, "rap") || strings.Contains(l, "hiphop"):
		return "hip hop"
	}
	return nil
}

// saveCrateAdd: change records and append new ones (skipping ids that already exist), in one save.
func saveCrateAdd(fns map[string]func(map[string]any), add []map[string]any) error {
	crateMu.Lock()
	defer crateMu.Unlock()
	doc, items, err := getCrate()
	if err != nil {
		return err
	}
	now := float64(time.Now().UnixMilli())
	have := map[string]bool{}
	for _, i := range items {
		have[str(i["id"])] = true
		if f, ok := fns[str(i["id"])]; ok {
			f(i)
			i["updatedAt"] = now
		}
	}
	raw, _ := doc["items"].([]any)
	for _, n := range add {
		if !have[str(n["id"])] {
			raw = append(raw, n)
		}
	}
	doc["items"] = raw
	if cfg.DryRun {
		return nil
	}
	return putCrate(doc)
}
