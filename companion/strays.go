package main

// Tracks in Rekordbox that live outside his DJ folders (an old Desktop folder, Downloads…). When he taps
// "Copy them into my DJ folder" in the app (prefs.strayCopyAt), each one is quality-checked and COPIED:
// good copies into <DJ folder>\<genre or Imported>, low-quality ones into the low-quality folder.
// The originals stay where they are, so Rekordbox keeps every cue point and nothing goes missing.

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

var (
	strayMu   sync.Mutex
	straySync bool // tests: copy right away instead of in the background
)

// strayFolder: a genre folder he already has whose name matches Rekordbox's genre, else "Imported".
func strayFolder(root, genre string) string {
	if genre != "" {
		ents, _ := os.ReadDir(root)
		for _, e := range ents {
			if e.IsDir() && strings.EqualFold(strings.TrimSuffix(e.Name(), " BADQUALITY"), genre) {
				return e.Name()
			}
		}
	}
	return "Imported"
}

func strayCopies(items []map[string]any, rb map[string]any) {
	if rb == nil || cfg.Assets == "" {
		return
	}
	at := 0.0
	for _, i := range items {
		if str(i["id"]) == "__prefs" {
			if p, ok := i["prefs"].(map[string]any); ok {
				at = num(p["strayCopyAt"])
			}
		}
	}
	var done struct {
		At float64 `json:"at"`
	}
	loadJSON(filepath.Join(dataDir, "strays-done.json"), &done)
	names := map[string]bool{}
	for _, f := range listLibrary() {
		names[strings.ToLower(filepath.Base(f.Full))] = true
	}
	all := strayFiles(rb, names)
	// Dec 3: strays can stay strays, but the ones in his playlists come in without asking
	inPl := rbPlaylistsOf(rb)
	var list []any
	for _, x := range all {
		p := str(x)
		if (at > done.At) || len(inPl[strings.ToLower(p[strings.LastIndexAny(p, `/\`)+1:])]) > 0 {
			list = append(list, x)
		}
	}
	if len(list) == 0 || !strayMu.TryLock() {
		return
	}
	if at < done.At {
		at = done.At
	}
	genres := map[string]string{}
	if tr, ok := rb["tracks"].(map[string]any); ok {
		for _, v := range tr {
			if a, _ := v.([]any); len(a) >= 7 {
				genres[str(a[5])] = str(a[6])
			}
		}
	}
	run := func() {
		defer strayMu.Unlock()
		n := 0
		for _, x := range list {
			src := filepath.FromSlash(str(x))
			g, _, err := gradeFile(src)
			root, sub := cfg.Assets, "Imported"
			if err == nil && g.Grade == "low" {
				root = lowRoot()
				sub = strayFolder(root, "") + " BADQUALITY"
			} else {
				sub = strayFolder(root, genres[str(x)])
			}
			dst := filepath.Join(root, sub, filepath.Base(src))
			if _, err := os.Stat(dst); err == nil {
				continue
			}
			if cfg.DryRun {
				continue
			}
			os.MkdirAll(filepath.Dir(dst), 0o755)
			if err := copyFile(src, dst); err != nil {
				log.Println("stray copy:", err)
				continue
			}
			logLibraryAction("copy_into_dj_folder", filepath.Base(src), "files", sub, src)
			n++
		}
		if !cfg.DryRun {
			saveJSON(filepath.Join(dataDir, "strays-done.json"), map[string]any{"at": at, "copied": n, "when": time.Now().Format(time.RFC3339)})
		}
		lastLib = time.Time{}
	}
	if cfg.DryRun || straySync {
		run()
		return
	}
	go run()
}
