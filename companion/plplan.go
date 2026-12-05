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
	approved    bool
	adds, moves []plMove
}

func playlistPlanApproved() bool {
	if cfg.Assets == "" {
		return true
	}
	_, err := os.Stat(filepath.Join(cfg.Assets, "_Clean Crate", "playlist-plan-approved.txt"))
	return err == nil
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
	state := "WAITING FOR YOUR OK: nothing below has been done yet."
	if p.approved {
		state = "Approved: these happen in the background."
	}
	fmt.Fprintf(&b, "Clean Crate genre playlists: plan\n%s\n\n", state)
	var mv []string
	for _, m := range p.moves {
		note := ""
		if m.On == "apple" {
			note = "  (Apple: added to the new one; take it out of the old one by hand)"
		}
		mv = append(mv, fmt.Sprintf("  %s: %s  —  %s → %s%s", plat[m.On], m.Track, short(m.From), short(m.To), note))
	}
	sort.Strings(mv)
	fmt.Fprintf(&b, "MOVES (%d)\n%s\n\n", len(mv), strings.Join(mv, "\n"))
	by := map[string][]string{}
	for _, a := range p.adds {
		k := plat[a.On] + " · " + short(a.To)
		by[k] = append(by[k], a.Track)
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
