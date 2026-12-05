package main

// Matching a downloaded file to a crate track, and picking its folder. Same rules as the cloud job:
// exact song only (every title word present; no remix/edit/flip words the crate title doesn't name),
// and the first artist must appear too, so a generic title can't land on the wrong track.

import (
	"path/filepath"
	"regexp"
	"strings"
)

var (
	nonAlnum   = regexp.MustCompile(`[^a-z0-9]+`)
	versionRe  = regexp.MustCompile(`\b(remix|edit|flip|bootleg|dub|vip|rework|refix|mashup|rmx)\b`)
	artistSep  = regexp.MustCompile(`(?i)\s*(,|&|\bx\b|\bfeat\.?|\bft\.?|\bvs\.?|\band\b|/)\s*`)
	stopTitle  = map[string]bool{"feat": true, "ft": true, "the": true, "original": true, "mix": true, "extended": true, "a": true}
	unsafeName = regexp.MustCompile(`[\\/:*?"<>|]+`)
	spaces     = regexp.MustCompile(`\s+`)
)

var fold = func() map[rune]string {
	m := map[rune]string{}
	for base, rs := range map[string]string{"a": "àáâãäåā", "e": "èéêëē", "i": "ìíîïī", "o": "òóôõöøō", "u": "ùúûüū",
		"n": "ñ", "c": "ç", "y": "ýÿ", "ss": "ß", "ae": "æ", "oe": "œ"} {
		for _, r := range rs {
			m[r] = base
		}
	}
	return m
}()

func normText(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if r >= 0x300 && r <= 0x36f { // combining accents (decomposed names)
			continue
		}
		if f, ok := fold[r]; ok {
			b.WriteString(f)
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(nonAlnum.ReplaceAllString(b.String(), " "))
}

func itemTitle(i map[string]any) string {
	if t := str(i["title"]); t != "" {
		return t
	}
	q := str(i["q"])
	if k := strings.Index(q, " - "); k >= 0 {
		return q[k+3:]
	}
	return q
}
func itemArtist(i map[string]any) string {
	if a := str(i["artist"]); a != "" {
		return a
	}
	q := str(i["q"])
	if k := strings.Index(q, " - "); k >= 0 {
		return q[:k]
	}
	return ""
}

func words(s string, skip map[string]bool) []string {
	var out []string
	for _, w := range strings.Fields(normText(s)) {
		if len(w) > 1 && !skip[w] {
			out = append(out, w)
		}
	}
	return out
}
func hasAll(hay string, ws []string) bool {
	h := " " + hay + " "
	for _, w := range ws {
		if !strings.Contains(h, " "+w+" ") {
			return false
		}
	}
	return true
}

// matchScore returns >0 when the file is this crate track.
func matchScore(i map[string]any, p Probe, file string) int {
	base := strings.TrimSuffix(filepath.Base(file), filepath.Ext(file))
	titleHay := normText(p.Title + " " + base)
	hay := normText(p.Title + " " + p.Artist + " " + base)
	title := itemTitle(i)
	tw := words(title, stopTitle)
	if len(tw) == 0 {
		nt := normText(title)
		if nt == "" || !strings.Contains(" "+titleHay+" ", " "+nt+" ") {
			return 0
		}
	} else if !hasAll(titleHay, tw) {
		return 0
	}
	// version guard: the file names a remix/edit the crate title doesn't
	if v := versionRe.FindString(normText(firstNonEmpty(p.Title, base))); v != "" && !versionRe.MatchString(normText(title)) {
		return 0
	}
	first := strings.TrimSpace(artistSep.Split(itemArtist(i), -1)[0])
	aw := words(first, nil)
	na := normText(first)
	if na == "" {
		return 0
	}
	if !strings.Contains(" "+hay+" ", " "+na+" ") && (len(aw) == 0 || !hasAll(hay, aw)) {
		// Store files sometimes carry no artist at all (e.g. "12345_Title_(Original_Mix).wav").
		// Accept those only for a track he bought (cart added/paid).
		c, _ := i["cart"].(map[string]any)
		cs := str(c["status"])
		if strings.TrimSpace(p.Artist) == "" && !strings.Contains(base, " - ") && (cs == "added" || cs == "paid") && len(tw) > 0 {
			return len(tw)
		}
		return 0
	}
	return len(tw) + len(aw) + 1
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

// wanted: crate tracks a download could be for (not removed, not already in the library at good/fine).
func wanted(i map[string]any) bool {
	if b, _ := i["deleted"].(bool); b {
		return false
	}
	g := str(i["libraryGrade"])
	return !(str(i["status"]) == "got" && (g == "good" || g == "fine"))
}

// bestMatch returns the crate track for a file, or nil when none or more than one fits equally.
func bestMatch(items []map[string]any, p Probe, file string) map[string]any {
	var best map[string]any
	bs, tie := 0, false
	for _, i := range items {
		if !wanted(i) {
			continue
		}
		s := matchScore(i, p, file)
		if s > bs {
			best, bs, tie = i, s, false
		} else if s == bs && s > 0 && normText(str(best["q"])) != normText(str(i["q"])) {
			tie = true
		}
	}
	if tie {
		return nil
	}
	return best
}

var genreFolders = []struct {
	re     *regexp.Regexp
	folder string
}{
	{regexp.MustCompile(`speed ?garage|bassline|uk ?garage|\bukg\b|2 ?step|garage|\b140\b|grime|uk ?funky|niche`), "UKG"},
	{regexp.MustCompile(`jungle`), "Jungle417"},
	{regexp.MustCompile(`drum ?(and|&|n|'n') ?bass|\bdnb\b|liquid|neuro`), "DnB"},
	{regexp.MustCompile(`reggaeton|perreo`), "Reggaeton old-new"},
	{regexp.MustCompile(`latin|baile|dembow|cumbia|funk carioca`), "Latin Beatz"},
	{regexp.MustCompile(`hip ?hop|\brap\b|trap|drill|plugg`), "Rap"},
	{regexp.MustCompile(`house|techno|\btech\b|disco|electronic|dance`), "House"},
}
var audioExt = regexp.MustCompile(`(?i)\.(wav|aiff?|flac|mp3|m4a)$`)

// lowCopyRel is the library path of the low-quality copy this track replaces ("" if none).
func lowCopyRel(i map[string]any) string {
	if str(i["libraryGrade"]) != "low" {
		return ""
	}
	return firstNonEmpty(str(i["libraryFile"]), str(i["file"]))
}

// folderFor: an upgrade goes where the copy it replaces lives (minus " BADQUALITY");
// otherwise by genre; unclear genre → by tempo; else UKG.
func folderFor(i map[string]any, file string, exists func(string) bool) string {
	if low := lowCopyRel(i); low != "" {
		rel := strings.TrimPrefix(filepath.ToSlash(low), "BADQUALITY/")
		dir := rel
		if audioExt.MatchString(rel) {
			dir = filepath.ToSlash(filepath.Dir(rel))
		}
		dir = strings.ReplaceAll(dir, " BADQUALITY/", "/")
		dir = strings.TrimSuffix(dir, " BADQUALITY")
		if dir != "" && dir != "." && !regexp.MustCompile(`(?i)soundcloud\s+rips`).MatchString(dir) && exists(dir) {
			return dir
		}
	}
	var tags []string
	if t, ok := i["tags"].([]any); ok {
		for _, x := range t {
			tags = append(tags, str(x))
		}
	}
	hay := strings.ToLower(strings.Join(append([]string{str(i["genre"]), str(i["q"])}, tags...), " "))
	for _, g := range genreFolders {
		if g.re.MatchString(hay) {
			return g.folder
		}
	}
	rh := analyzeRhythm(file)
	b := rh.BPM
	switch {
	case b >= 160 || (b > 0 && b <= 95): // 170 jungle/DnB often reads as 85
		if rh.Breaks >= rhythmCalibration().BreaksJungle {
			return "Jungle417"
		}
		return "DnB"
	case b > 145 && rh.Breaks >= rhythmCalibration().BreaksJungle:
		return "Jungle417" // breaks between UKG and DnB speed
	case b >= 118 && b < 128:
		return "House"
	}
	return "UKG"
}

func safeName(s string) string {
	s = strings.TrimSpace(spaces.ReplaceAllString(unsafeName.ReplaceAllString(s, " "), " "))
	if len(s) > 150 {
		s = s[:150]
	}
	return strings.TrimRight(s, ". ")
}

var reCache = map[string]*regexp.Regexp{}

func mustRe(s string) *regexp.Regexp {
	if r, ok := reCache[s]; ok {
		return r
	}
	r := regexp.MustCompile(s)
	reCache[s] = r
	return r
}
