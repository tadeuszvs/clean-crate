package main

// Playlist re-sort plan (Dec 4): with the new genre rules, every add and move for the Clean Crate genre
// playlists is listed in _Clean Crate/playlist-plan.txt. Nothing is added or moved until he approves
// (the file playlist-plan-approved.txt exists); after that, adds and moves go ahead as they come up.
// Moves on SoundCloud take the song out of the old playlist; Apple Music moves are listed only (Clean
// Crate can't take songs out of Apple playlists yet).

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type plMove struct{ On, From, To, Track string }

type plPlan struct {
	approvals   map[string]bool
	adds, moves []plMove
}

// playlist-plan-approved.txt: one approved change per line, "on|Clean Crate · Genre|Artist - Title"
// (on = sc or apple). Only those go ahead; anything new waits for the next review. A line "*" approves
// everything (for later, once the rules are trusted).
func playlistApprovals() map[string]bool {
	out := map[string]bool{}
	if cfg.Assets == "" {
		out["*"] = true
		return out
	}
	b, err := os.ReadFile(filepath.Join(cfg.Assets, "_Clean Crate", "playlist-plan-approved.txt"))
	if err != nil {
		return out
	}
	for _, l := range strings.Split(string(b), "\n") {
		l = strings.TrimSpace(l)
		if l == "*" {
			out["*"] = true
			continue
		}
		if p := strings.SplitN(l, "|", 3); len(p) == 3 {
			out[p[0]+"|"+p[1]+"|"+normText(p[2])] = true
		}
	}
	return out
}

func (p *plPlan) ok(on, list, track string) bool {
	return p.approvals["*"] || p.approvals[on+"|"+list+"|"+normText(track)]
}

func dedupe(l []plMove) []plMove {
	seen := map[string]bool{}
	var out []plMove
	for _, m := range l {
		k := m.On + "|" + m.From + "|" + m.To + "|" + normText(m.Track)
		if !seen[k] {
			seen[k] = true
			out = append(out, m)
		}
	}
	return out
}

func (p *plPlan) write() {
	if cfg.Assets == "" || cfg.DryRun {
		return
	}
	p.moves, p.adds = dedupe(p.moves), dedupe(p.adds)
	plat := map[string]string{"sc": "SoundCloud", "apple": "Apple Music"}
	short := func(s string) string { return strings.TrimPrefix(s, "Clean Crate · ") }
	var b strings.Builder
	state := "Lines marked [ok] are approved and happen in the background; the rest wait for your OK."
	fmt.Fprintf(&b, "Clean Crate genre playlists: plan\n%s\n\n", state)
	var mv []string
	for _, m := range p.moves {
		note := ""
		if m.On == "apple" {
			note = "  (Apple: added to the new one; take it out of the old one by hand)"
		}
		mark := "      "
		if p.ok(m.On, m.To, m.Track) {
			mark = "[ok]  "
		}
		mv = append(mv, fmt.Sprintf("  %s%s: %s  —  %s → %s%s", mark, plat[m.On], m.Track, short(m.From), short(m.To), note))
	}
	sort.Strings(mv)
	fmt.Fprintf(&b, "MOVES (%d)\n%s\n\n", len(mv), strings.Join(mv, "\n"))
	by := map[string][]string{}
	for _, a := range p.adds {
		k := plat[a.On] + " · " + short(a.To)
		mark := ""
		if p.ok(a.On, a.To, a.Track) {
			mark = "[ok] "
		}
		by[k] = append(by[k], mark+a.Track)
	}
	var keys []string
	for k := range by {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	fmt.Fprintf(&b, "ADDS (%d)\n", len(p.adds))
	for _, k := range keys {
		sort.Strings(by[k])
		fmt.Fprintf(&b, "  %s (%d)\n    %s\n", k, len(by[k]), strings.Join(by[k], "\n    "))
	}
	path := filepath.Join(cfg.Assets, "_Clean Crate", "playlist-plan.txt")
	if old, err := os.ReadFile(path); err == nil && string(old) == b.String() {
		return
	}
	os.WriteFile(path, []byte(b.String()), 0o644)
}
