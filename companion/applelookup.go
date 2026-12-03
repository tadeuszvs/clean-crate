package main

// Finds the Apple Music song page for library songs that have no Apple link stored, using Apple's
// public iTunes Search (no sign-in, no user data). Exact song only: every title word, the first artist,
// and the same version (remix/edit/VIP… must match). Results are cached in apple-urls.json.

import (
	"encoding/json"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

var (
	appleMu    sync.Mutex
	appleCache map[string]string // normalized "artist - title" -> song URL ("" = not on Apple Music)
	appleQueue []string
)

func appleCachePath() string { return filepath.Join(cfg.Assets, "_Clean Crate", "apple-urls.json") }

func appleLookupURL(q string) (string, bool) {
	appleMu.Lock()
	defer appleMu.Unlock()
	if appleCache == nil {
		appleCache = map[string]string{}
		loadJSON(appleCachePath(), &appleCache)
	}
	k := normText(q)
	u, ok := appleCache[k]
	if !ok {
		for _, x := range appleQueue {
			if x == q {
				return "", false
			}
		}
		appleQueue = append(appleQueue, q)
	}
	return u, ok
}

// resolveAppleQueue looks up to n queued songs (about one every 3 seconds).
func resolveAppleQueue(n int) {
	for k := 0; k < n; k++ {
		appleMu.Lock()
		if len(appleQueue) == 0 {
			appleMu.Unlock()
			return
		}
		q := appleQueue[0]
		appleQueue = appleQueue[1:]
		appleMu.Unlock()
		u, err := itunesFind(q)
		if err != nil {
			return // rate limited or offline: try again next minute
		}
		appleMu.Lock()
		appleCache[normText(q)] = u
		saveJSON(appleCachePath(), appleCache)
		appleMu.Unlock()
		time.Sleep(3 * time.Second)
	}
}

func itunesFind(q string) (string, error) {
	artist, title := "", q
	if k := strings.Index(q, " - "); k >= 0 {
		artist, title = q[:k], q[k+3:]
	}
	r, err := (&http.Client{Timeout: 20 * time.Second}).Get("https://itunes.apple.com/search?entity=song&limit=15&country=US&term=" + url.QueryEscape(artist+" "+title))
	if err != nil {
		return "", err
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return "", errString("itunes " + r.Status)
	}
	var res struct {
		Results []struct {
			TrackName  string `json:"trackName"`
			ArtistName string `json:"artistName"`
			TrackID    int64  `json:"trackId"`
		} `json:"results"`
	}
	if err := json.NewDecoder(r.Body).Decode(&res); err != nil {
		return "", err
	}
	tw := words(title, stopTitle)
	first := strings.TrimSpace(artistSep.Split(artist, -1)[0])
	aw := words(first, nil)
	wantV := versionRe.FindAllString(normText(title), -1)
	for _, x := range res.Results {
		name := normText(x.TrackName)
		if len(tw) == 0 || !hasAll(name, tw) || (len(aw) > 0 && !hasAll(normText(x.ArtistName+" "+x.TrackName), aw)) {
			continue
		}
		if strings.Join(versionRe.FindAllString(name, -1), ",") != strings.Join(wantV, ",") {
			continue // different version = different song
		}
		return "https://music.apple.com/us/song/" + itoa64(x.TrackID), nil
	}
	return "", nil
}

func itoa64(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}

type errString string

func (e errString) Error() string { return string(e) }
