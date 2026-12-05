package main

// Which Clean Crate genre playlist a song belongs in (Dec 4). Old rule matched words anywhere, including
// the file name, so "Bassline Junkie (DON DARKOE banned remix)" landed in UKG. New order, most trusted first:
//   1. the folder he keeps the file in (UKG, DnB, House, Jungle417, Rap, Reggaeton…)
//   2. the genre tag in his DJ software, when it names a genre we have
//   3. BPM: 160–180 DnB/Jungle, 133–145 UKG, 118–132 House
//   4. the artist's usual genre in his own collection (Efan, Jude, SKYHIGH → UKG)
//   5. the store's or SoundCloud's genre label
// Never the song title or file name.

import (
	"path/filepath"
	"strings"
)

type genreCtx struct {
	byKey    map[string]rbInfo         // song key -> what his DJ software knows
	artist   map[string]map[string]int // artist -> genre -> count (from his folders)
	djFolder map[string]string         // file base name (lower) -> folder genre
	override map[string]string         // his corrections
}

type rbInfo struct {
	folder, tag, path string
	bpm               float64
}

var folderGenre = []struct{ re, name string }{
	{`ukg|garage|speed`, "UKG"},
	{`jungle`, "Jungle"},
	{`dnb|drum`, "DnB"},
	{`reggaeton|perreo`, "Reggaeton"},
	{`latin`, "Latin"},
	{`rap|hip ?hop`, "Rap"},
	{`^house|deep house|tech house`, "House"},
}

func genreOfFolder(f string) string {
	f = strings.ToLower(f)
	for _, g := range folderGenre {
		if mustRe(g.re).MatchString(f) {
			return g.name
		}
	}
	return ""
}

var tagGenre = []struct{ re, name string }{
	{`speed ?garage|uk ?garage|\bukg\b|2 ?step|bassline|grime|garage`, "UKG"},
	{`jungle`, "Jungle"},
	{`drum ?(and|&|n|'n') ?bass|\bdnb\b|liquid|neuro`, "DnB"},
	{`reggaeton|perreo`, "Reggaeton"},
	{`latin|baile|dembow|cumbia`, "Latin"},
	{`hip ?hop|\brap\b|trap|drill`, "Rap"},
	{`house|techno|disco`, "House"},
}

func genreOfTag(t string) string {
	t = strings.ToLower(t)
	for _, g := range tagGenre {
		if mustRe(g.re).MatchString(t) {
			return g.name
		}
	}
	return ""
}

var remixerRe = mustRe(`\(([^()]+?)\s+(remix|flip|bootleg|edit|vip)\)`)

func artistNorm(a string) string {
	a = strings.ToLower(a)
	for _, sep := range []string{" feat", " ft.", " ft ", ",", " x ", " & ", " and "} {
		if k := strings.Index(a, sep); k > 0 {
			a = a[:k]
		}
	}
	return normText(a)
}

func newGenreCtx(items []map[string]any) *genreCtx {
	c := &genreCtx{byKey: map[string]rbInfo{}, artist: map[string]map[string]int{}, djFolder: map[string]string{}, override: map[string]string{}}
	var rawOverrides map[string]string
	if cfg.Assets != "" {
		loadJSON(filepath.Join(cfg.Assets, "_Clean Crate", "playlist-overrides.json"), &rawOverrides)
		for k, v := range rawOverrides {
			c.override[normText(k)] = v
		}
	}
	count := func(artist, g string) {
		if artist == "" || g == "" {
			return
		}
		a := artistNorm(artist)
		if c.artist[a] == nil {
			c.artist[a] = map[string]int{}
		}
		c.artist[a][g]++
	}
	if rb := currentRB(items, nil); rb != nil {
		tr, _ := rb["tracks"].(map[string]any)
		for _, v := range tr {
			arr, ok := v.([]any)
			if !ok || len(arr) < 6 {
				continue
			}
			p := strings.ReplaceAll(str(arr[5]), "\\", "/")
			folder := filepath.Base(filepath.Dir(p))
			tag := ""
			if len(arr) > 6 {
				tag = str(arr[6])
			}
			info := rbInfo{folder: folder, tag: tag, bpm: num(arr[1]), path: str(arr[5])}
			c.byKey[keyOf(str(arr[3]), str(arr[4]))] = info
			c.djFolder[strings.ToLower(filepath.Base(p))] = genreOfFolder(folder)
			g := genreOfFolder(folder)
			if g == "" {
				g = genreOfTag(tag)
			}
			count(str(arr[3]), g)
		}
	}
	for _, i := range items {
		if lf := str(i["libraryFile"]); lf != "" {
			count(itemArtist(i), genreOfFolder(strings.SplitN(strings.ReplaceAll(lf, "\\", "/"), "/", 2)[0]))
		}
	}
	c.learn(rawOverrides)
	return c
}

// strongFor: the playlist from a strong clue only (his correction, his folder, his DJ software's tag), or "".
// A song already in a playlist only moves on a strong clue (Dec 4: 6 of his 8 skipped moves came from
// BPM or the artist's usual genre); weak clues only decide where new songs go.
func (c *genreCtx) strongFor(i map[string]any) string {
	if g := c.override[normText(str(i["q"]))]; g != "" {
		return "Clean Crate · " + g
	}
	if lf := str(i["libraryFile"]); lf != "" {
		if g := genreOfFolder(strings.SplitN(strings.ReplaceAll(lf, "\\", "/"), "/", 2)[0]); g != "" {
			return "Clean Crate · " + g
		}
	}
	if info, ok := c.byKey[songKey(i)]; ok {
		if g := genreOfFolder(info.folder); g != "" {
			return "Clean Crate · " + g
		}
		if g := genreOfTag(info.tag); g != "" {
			return "Clean Crate · " + g
		}
	}
	return ""
}

func (c *genreCtx) playlistFor(i map[string]any) string {
	pick := func(g string) string {
		if g == "" {
			return ""
		}
		return "Clean Crate · " + g
	}
	// 0. his own corrections (playlist-overrides.json: "artist - title": "DnB")
	if g := c.override[normText(str(i["q"]))]; g != "" {
		return pick(g)
	}
	// 1. his folder
	if lf := str(i["libraryFile"]); lf != "" {
		if g := genreOfFolder(strings.SplitN(strings.ReplaceAll(lf, "\\", "/"), "/", 2)[0]); g != "" {
			return pick(g)
		}
	}
	info, hasRB := c.byKey[songKey(i)]
	if hasRB {
		if g := genreOfFolder(info.folder); g != "" {
			return pick(g)
		}
		// 2. his DJ software's genre tag
		if g := genreOfTag(info.tag); g != "" {
			return pick(g)
		}
	}
	// 3. a clear non-dance label (hip-hop, reggaeton, latin) from the store/SoundCloud: BPM can't tell
	//    a rap song from DnB (double time) or UKG (half time), so this comes before BPM
	var tags []string
	if t, ok := i["tags"].([]any); ok {
		for _, x := range t {
			tags = append(tags, str(x))
		}
	}
	label := genreOfTag(strings.Join(append([]string{str(i["genre"])}, tags...), " "))
	if label == "Rap" || label == "Reggaeton" || label == "Latin" {
		return pick(label)
	}
	// 4. the artist's usual genre in his collection
	if m := c.artist[artistNorm(itemArtist(i))]; m != nil {
		best, n, total := "", 0, 0
		for g, k := range m {
			total += k
			if k > n {
				best, n = g, k
			}
		}
		if n >= 2 && n*10 >= total*6 {
			return pick(best)
		}
	}
	// 5. tempo — only for songs that look like dance music (a dance label, or an artist he has in his
	//    dance folders); an unlabeled rap song shouldn't be guessed from its tempo.
	//    Dec 5: a reading of 85–95 is half of jungle/DnB tempo; chopped breaks (the breakbeat score from
	//    the file itself) mark jungle, even between UKG and DnB speed (Doja Cat "Juicy" was in UKG).
	bpm := num(i["bpm"])
	dance := label != "" || c.artist[artistNorm(itemArtist(i))] != nil
	var rh rhythm
	if p := c.filePath(i, info, hasRB); p != "" {
		rh = rhythmFor(p)
		dance = dance || rh.Breaks > 0
	}
	if !dance {
		bpm = 0
	}
	if bpm == 0 && hasRB {
		bpm = info.bpm
	}
	if bpm == 0 && dance {
		bpm = rh.BPM
	}
	if bpm >= 80 && bpm <= 95 {
		bpm *= 2
	}
	breaks := rh.Breaks >= rhythmCalibration().BreaksJungle
	jungleTag := strings.Contains(strings.ToLower(str(i["genre"])+" "+strings.Join(tags, " ")), "jungle") || strings.Contains(strings.ToLower(str(i["genre"])), "breakbeat")
	switch {
	case bpm >= 160 && bpm <= 185:
		if breaks || jungleTag {
			return pick("Jungle")
		}
		return pick("DnB")
	case bpm > 145 && bpm < 160:
		if breaks || jungleTag {
			return pick("Jungle")
		}
		if label != "" {
			return pick(label)
		}
		return pick("DnB")
	case bpm >= 129 && bpm <= 145:
		if jungleTag { // Dec 5: the breakbeat score overlaps on his real UKG (swung hats score high), so at
			return pick("Jungle") // garage speed only a jungle/breakbeat label moves a song out of UKG
		}
		return pick("UKG")
	case bpm >= 115 && bpm < 129:
		if label == "UKG" {
			return pick("UKG")
		}
		return pick("House")
	}
	// 6. the store's / SoundCloud's dance label
	return pick(label)
}

// filePath: the song's file on this computer, from his folders or his DJ software.
func (c *genreCtx) filePath(i map[string]any, info rbInfo, hasRB bool) string {
	if lf := str(i["libraryFile"]); lf != "" && cfg.Assets != "" {
		return filepath.Join(cfg.Assets, filepath.FromSlash(strings.ReplaceAll(lf, "\\", "/")))
	}
	if hasRB && info.path != "" && !strings.Contains(info.path, "://") {
		return filepath.FromSlash(strings.TrimPrefix(strings.ReplaceAll(info.path, "\\", "/"), "file://localhost/"))
	}
	return ""
}

// learn: his corrections teach (Dec 5). Each "Artist - Title": "Genre" counts 3 times for the artist and
// for any remixer, so similar songs follow his call instead of the rule that got it wrong.
func (c *genreCtx) learn(raw map[string]string) {
	add := func(artist, g string) {
		a := artistNorm(artist)
		if a == "" || g == "" {
			return
		}
		if c.artist[a] == nil {
			c.artist[a] = map[string]int{}
		}
		c.artist[a][g] += 3
	}
	for k, g := range raw {
		if j := strings.Index(k, " - "); j > 0 {
			add(k[:j], g)
		}
		if m := remixerRe.FindStringSubmatch(strings.ToLower(k)); m != nil {
			add(m[1], g)
		}
	}
}
