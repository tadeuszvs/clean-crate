package main

// Which artists he puts in his DJ playlists (Dec 3, 2026: second only to what he tells us in "Your
// sound"). Many DJs keep a wide collection and only put what they'd actually play into playlists.
//   - Rekordbox: playlists from the collection export ("__rbexport"), streaming tracks included
//   - Serato: crates in Music\_Serato_\Subcrates (Clean Crate's own crates left out)
//   - Traktor: playlists in collection.nml
// Each track counts once however many playlists it's in. His own artist name(s) never count.

import (
	"encoding/xml"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf16"
)

func soundMe(items []map[string]any) map[string]bool {
	me := map[string]bool{}
	for _, i := range items {
		if str(i["id"]) != "__prefs" {
			continue
		}
		p, _ := i["prefs"].(map[string]any)
		s, _ := p["sound"].(map[string]any)
		l, _ := s["me"].([]any)
		for _, x := range l {
			if n := normText(str(x)); n != "" {
				me[n] = true
			}
		}
	}
	return me
}

func seratoCrateFiles() []string {
	h, _ := os.UserHomeDir()
	dir := filepath.Join(h, "Music", "_Serato_", "Subcrates")
	if x := os.Getenv("CC_SERATO_CRATES"); x != "" {
		dir = x
	}
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, e := range ents {
		if !strings.HasSuffix(strings.ToLower(e.Name()), ".crate") || strings.HasPrefix(e.Name(), "Clean Crate") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		for _, o := range seratoChunks(b, "otrk") {
			for _, p := range seratoChunks(o, "ptrk") {
				u := make([]uint16, len(p)/2)
				for k := range u {
					u[k] = uint16(p[2*k])<<8 | uint16(p[2*k+1])
				}
				out = append(out, string(utf16.Decode(u)))
			}
		}
	}
	return out
}

func traktorPlaylistFiles(p string) []string {
	f, err := os.Open(p)
	if err != nil {
		return nil
	}
	defer f.Close()
	dec := xml.NewDecoder(f)
	var out []string
	inPL := false
	for {
		tok, err := dec.Token()
		if err == io.EOF || err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if t.Name.Local == "PLAYLISTS" {
				inPL = true
			}
			if inPL && t.Name.Local == "PRIMARYKEY" {
				for _, a := range t.Attr {
					if a.Name.Local == "KEY" {
						out = append(out, strings.ReplaceAll(a.Value, "/:", "/"))
					}
				}
			}
		case xml.EndElement:
			if t.Name.Local == "PLAYLISTS" {
				inPL = false
			}
		}
	}
	return out
}

// playlistArtists: artists by how many distinct tracks of theirs sit in his DJ playlists.
func playlistArtists(items []map[string]any, rb map[string]any, sources []djSource, lib []libEntry) []map[string]any {
	me := soundMe(items)
	who := map[string][2]string{} // file name -> artist, title
	all := map[string]rbExpTrack{}
	for _, src := range sources {
		for k, t := range src.Tracks {
			if _, ok := all[k]; !ok {
				all[k] = t
			}
			if _, ok := who[k]; !ok && t.A != "" {
				who[k] = [2]string{t.A, t.T}
			}
		}
	}
	for _, e := range lib {
		k := strings.ToLower(filepath.Base(e.R))
		if _, ok := who[k]; !ok {
			who[k] = [2]string{e.A, e.T}
		}
	}
	tracks := map[string]bool{}
	if rb != nil {
		st, _ := rb["streaming"].([]any)
		pls, _ := rb["playlists"].([]any)
		for _, p := range pls {
			m, _ := p.(map[string]any)
			t, _ := m["t"].([]any)
			for _, x := range t {
				k := str(x)
				if strings.HasPrefix(k, "~") {
					if n := atoi(k[1:]); n >= 0 && n < len(st) {
						s, _ := st[n].(map[string]any)
						ak := "~" + normText(str(s["a"])) + "|" + normText(str(s["t"]))
						who[ak] = [2]string{str(s["a"]), str(s["t"])}
						tracks[ak] = true
					}
					continue
				}
				tracks[k] = true
			}
		}
	}
	add := func(paths []string) {
		for _, p := range paths {
			tracks[strings.ToLower(p[strings.LastIndexAny(p, `/\`)+1:])] = true
		}
	}
	add(seratoCrateFiles())
	if p := traktorNML(); p != "" {
		add(traktorPlaylistFiles(p))
	}
	credit := creditsFor(all)
	count := map[string]int{}
	names := map[string]string{}
	for k := range tracks {
		w, ok := who[k]
		if !ok || w[0] == "" {
			if i := strings.Index(k, " - "); i > 0 {
				w = [2]string{k[:i], k[i+3:]}
			} else {
				continue
			}
		}
		for _, a := range credit(w[0], w[1]) {
			n := normText(a)
			if me[n] || n == "" {
				continue
			}
			count[n]++
			if names[n] == "" || strings.ToLower(names[n]) == names[n] {
				names[n] = a
			}
		}
	}
	var out []map[string]any
	for n, c := range count {
		out = append(out, map[string]any{"a": names[n], "n": c})
	}
	sort.Slice(out, func(a, b int) bool {
		if out[a]["n"].(int) != out[b]["n"].(int) {
			return out[a]["n"].(int) > out[b]["n"].(int)
		}
		return str(out[a]["a"]) < str(out[b]["a"])
	})
	if len(out) > 25 {
		out = out[:25]
	}
	return out
}
