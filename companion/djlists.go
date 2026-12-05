package main

// DJ playlists (Dec 4): most of an Apple Music library isn't music he DJs. He ticks which playlists hold
// his DJ tracks (in the app); only songs in those, plus his DJ software's playlists and, if he says so,
// his SoundCloud likes, belong in the crate. Everything else in his libraries is left alone completely.
//
//   prefs.djLists = { picked: true, apple: ["UKG", "LockedGarageBangaz"], scLikes: true }
//
// The extension reads each ticked playlist once a day (read only, a small window only while he's away).
// Songs there that aren't in his DJ folders get a crate record on their own (he already chose them by
// ticking the playlist). A song he takes out of every ticked playlist leaves the crate unless it was
// already downloaded.

import (
	"crypto/sha1"
	"encoding/hex"
	"strings"
	"time"
)

type djChoice struct {
	Picked  bool
	Apple   []string
	SCLikes bool
}

func djPrefs(items []map[string]any) djChoice {
	c := djChoice{SCLikes: true}
	for _, i := range items {
		if str(i["id"]) != "__prefs" {
			continue
		}
		p, _ := i["prefs"].(map[string]any)
		d, _ := p["djLists"].(map[string]any)
		if d == nil {
			return c
		}
		c.Picked = d["picked"] == true
		c.SCLikes = d["scLikes"] != false
		if a, ok := d["apple"].([]any); ok {
			for _, x := range a {
				// Clean Crate's own playlists are filled by the app: never a source for the crate
				if n := str(x); n != "" && !strings.HasPrefix(strings.ToLower(n), "clean crate") {
					c.Apple = append(c.Apple, n)
				}
			}
		}
	}
	return c
}

func plSnapName(list string) string {
	h := sha1.Sum([]byte(strings.ToLower(strings.TrimSpace(list))))
	return "pl-" + hex.EncodeToString(h[:5])
}

// djPlaylistTodos: the daily read of each ticked Apple Music playlist whose page we know.
func djPlaylistTodos(items []map[string]any) []todo {
	c := djPrefs(items)
	if !c.Picked || len(c.Apple) == 0 {
		return nil
	}
	var snap libSnap
	loadJSON(snapPath("apple"), &snap)
	urls := map[string]string{}
	for _, l := range snap.Lists {
		urls[strings.ToLower(l.N)] = l.U
	}
	var out []todo
	for _, n := range c.Apple {
		u := urls[strings.ToLower(n)]
		// due once a day, or after a "Read my libraries now" tap
		if u == "" || (!readStopTime().IsZero() && time.Since(readStopTime()) < 15*time.Minute) || !(snapDue(plSnapName(n)) || snapTime(plSnapName(n)).Before(readNowAt(items))) {
			continue
		}
		out = append(out, todo{Type: "library_playlist", ID: "__pl:" + n, Track: n + " (read only)", On: "apple", List: n, URL: u})
	}
	return out
}

// djReadLists: his ticked Apple playlists that a library read covers (the ones Clean Crate can open).
func djReadLists(items []map[string]any) []string {
	c := djPrefs(items)
	if !c.Picked {
		return nil
	}
	var snap libSnap
	loadJSON(snapPath("apple"), &snap)
	urls := map[string]bool{}
	for _, l := range snap.Lists {
		if l.U != "" {
			urls[strings.ToLower(l.N)] = true
		}
	}
	var out []string
	for _, n := range c.Apple {
		if urls[strings.ToLower(n)] {
			out = append(out, n)
		}
	}
	return out
}

// readDoneAt: when the whole read (Apple Music, SoundCloud likes and each DJ playlist) last finished:
// the oldest of those reads. A tap counts as done once this is after it.
func readDoneAt(items []map[string]any) time.Time {
	t := snapTime("apple")
	if s := snapTime("sc"); s.Before(t) {
		t = s
	}
	for _, n := range djReadLists(items) {
		if s := snapTime(plSnapName(n)); s.Before(t) {
			t = s
		}
	}
	return t
}

// readLastAt: when the latest read finished (the newest of Apple Music, SoundCloud and the DJ playlists).
func readLastAt(items []map[string]any) time.Time {
	t := snapTime("apple")
	if s := snapTime("sc"); s.After(t) {
		t = s
	}
	for _, n := range djReadLists(items) {
		if s := snapTime(plSnapName(n)); s.After(t) {
			t = s
		}
	}
	return t
}

type djSong struct {
	Q, List, URL string
}

// djSongs: every song in his ticked playlists (and SoundCloud likes, when they count), by song key.
func djSongs(items []map[string]any) (map[string]djSong, bool) {
	c := djPrefs(items)
	if !c.Picked {
		return nil, false
	}
	out := map[string]djSong{}
	for _, n := range c.Apple {
		var s libSnap
		loadJSON(snapPath(plSnapName(n)), &s)
		if t, err := time.Parse(time.RFC3339, s.At); err != nil || time.Since(t) > 14*24*time.Hour {
			continue
		}
		for k, q := range snapKeys("apple", s.Songs) {
			if _, ok := out[k]; !ok {
				out[k] = djSong{Q: q, List: n}
			}
		}
	}
	if c.SCLikes {
		if s, ok := loadSnap("sc"); ok {
			for _, x := range s.Songs {
				for k, q := range snapKeys("sc", []libSong{x}) {
					if _, ok := out[k]; !ok {
						out[k] = djSong{Q: q, List: "SoundCloud likes", URL: x.U}
					}
				}
			}
		}
	}
	return out, true
}

// djListPatches: crate records for DJ-playlist songs that aren't in his folders yet, and retiring records
// for songs that are no longer in any DJ playlist (never ones already downloaded).
func djListPatches(items []map[string]any, assetsHas func(string) bool, patches map[string]map[string]any) {
	songs, picked := djSongs(items)
	if !picked {
		return
	}
	c := djPrefs(items)
	readAll := true // only retire when every ticked playlist has a recent read
	for _, n := range c.Apple {
		var s libSnap
		loadJSON(snapPath(plSnapName(n)), &s)
		if s.At == "" || s.Partial {
			readAll = false
		}
	}
	if c.SCLikes {
		var s libSnap
		loadJSON(snapPath("sc"), &s)
		if s.Partial {
			readAll = false // a cut-short likes read never takes songs out of the crate
		}
	}
	have := map[string]map[string]any{} // any record for the song, kept or not
	now := time.Now().UnixMilli()
	for _, i := range items {
		if str(i["kind"]) != "" {
			continue
		}
		k := songKey(i)
		if prev := have[k]; prev == nil || prev["deleted"] == true {
			have[k] = i
		}
		from := str(i["from"])
		ours := i["djList"] != nil || strings.HasPrefix(from, "library check (Apple")
		if readAll && ours && i["deleted"] != true && str(i["status"]) != "got" && str(i["streaming"]) == "" {
			if _, still := songs[k]; !still {
				patches[str(i["id"])] = map[string]any{"deleted": true, "removedWhy": notDJ, "updatedAt": now}
			}
		}
	}
	// songs he removed from a library himself stay out of the crate, even while still liked elsewhere
	// (ORANGE SODA, Look At Me!, Dec 4); matched loosely so "(Prod. …)" tags don't slip past
	removed := map[string]removal{}
	loadJSON(removedPath(), &removed)
	gone := func(k string) bool {
		if _, ok := removed[k]; ok {
			return true
		}
		a := strings.SplitN(k, "|", 2)
		for rk := range removed {
			b := strings.SplitN(rk, "|", 2)
			if len(a) == 2 && len(b) == 2 && b[1] != "" && a[0] == b[0] && strings.HasPrefix(a[1], b[1]) {
				return true
			}
		}
		return false
	}
	for k, s := range songs {
		if assetsHas(k) || gone(k) {
			continue
		}
		if i := have[k]; i != nil {
			// back in a DJ playlist after being taken out: back in the crate (anything else he removed stays removed)
			if i["deleted"] == true && str(i["removedWhy"]) == notDJ {
				patches[str(i["id"])] = map[string]any{"deleted": false, "removedWhy": nil, "updatedAt": now}
			}
			continue
		}
		p := map[string]any{"__create": true, "q": s.Q, "status": "get", "found": "queued", "from": fromFor(s.List), "djList": s.List, "updatedAt": now, "deleted": false, "undone": nil}
		if s.URL != "" {
			p["soundcloud"] = s.URL
		}
		patches[mirrorID("dj", k)] = p
	}
}

const notDJ = "not in any of your DJ playlists"

// fromFor keeps the existing meaning of "from": the song is already in that library.
func fromFor(list string) string {
	if list == "SoundCloud likes" {
		return "soundcloud like"
	}
	return "apple music playlist"
}
