package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf16"
)

func gen(t *testing.T, out string, args ...string) {
	a := append([]string{"-v", "error", "-y"}, args...)
	a = append(a, out)
	if b, err := exec.Command("ffmpeg", a...).CombinedOutput(); err != nil {
		t.Fatal(string(b))
	}
	old := time.Now().Add(-2 * time.Minute)
	os.Chtimes(out, old, old)
}

func TestEndToEnd(t *testing.T) {
	root := t.TempDir()
	dl, assets, bad := filepath.Join(root, "Downloads"), filepath.Join(root, "Assets"), filepath.Join(root, "Bad")
	for _, d := range []string{dl, filepath.Join(assets, "UKG"), filepath.Join(assets, "House"), filepath.Join(assets, "_Clean Crate"), filepath.Join(bad, "House BADQUALITY")} {
		os.MkdirAll(d, 0o755)
	}
	noise := []string{"-f", "lavfi", "-i", "anoisesrc=d=100:c=white:r=44100:a=0.3", "-ac", "2"}
	gen(t, filepath.Join(dl, "Artist A - Closer (Original Mix).wav"), noise...)                                     // purchase, upgrade
	gen(t, filepath.Join(dl, "Random Song.mp3"), append(noise, "-b:a", "320k")...)                                  // not crate
	gen(t, filepath.Join(dl, "Artist B - Night (VIP).wav"), noise...)                                               // wrong version
	gen(t, filepath.Join(dl, "Other Guy - Closer.wav"), noise...)                                                   // wrong artist
	gen(t, filepath.Join(dl, "Céline X - Low One.mp3"), append(noise, "-b:a", "128k", "-af", "lowpass=f=15000")...) // low
	gen(t, filepath.Join(assets, "UKG", "Artist A - Closer.mp3"), append(noise, "-t", "5", "-b:a", "128k")...)
	gen(t, filepath.Join(bad, "House BADQUALITY", "DJ Echo - Sunrise Groove.mp3"), append(noise, "-t", "5", "-b:a", "128k")...)
	gen(t, filepath.Join(root, "Sunrise Groove.flac"), noise...)
	// a Bandcamp-style zip with the House upgrade inside
	zf, _ := os.Create(filepath.Join(dl, "DJ Echo - Sunrise.zip"))
	zw := zip.NewWriter(zf)
	w, _ := zw.Create("DJ Echo - Sunrise/01 DJ Echo - Sunrise Groove.flac")
	src, _ := os.Open(filepath.Join(root, "Sunrise Groove.flac"))
	io.Copy(w, src)
	src.Close()
	zw.Close()
	zf.Close()
	old := time.Now().Add(-2 * time.Minute)
	os.Chtimes(filepath.Join(dl, "DJ Echo - Sunrise.zip"), old, old)

	var mu sync.Mutex
	crate := map[string]any{"items": []any{
		map[string]any{"id": "a1", "q": "Artist A - Closer", "artist": "Artist A", "title": "Closer", "status": "get", "from": "upgrade", "libraryFile": "UKG/Artist A - Closer.mp3", "libraryGrade": "low", "genre": "uk garage", "cart": map[string]any{"store": "Beatport", "status": "paid"}},
		map[string]any{"id": "b1", "q": "Artist B - Night", "status": "get"},
		map[string]any{"id": "c1", "q": "Celine X - Low One", "status": "get", "genre": "bassline"},
		map[string]any{"id": "d1", "q": "DJ Echo - Sunrise Groove", "status": "get", "libraryFile": "BADQUALITY/House BADQUALITY", "libraryGrade": "low"},
		map[string]any{"id": "e1", "q": "Someone - Saved", "status": "get", "save": map[string]any{"apple": "123"}},
	}, "other": "kept"}
	puts := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method == "PUT" {
			puts++
			json.NewDecoder(r.Body).Decode(&crate)
			return
		}
		json.NewEncoder(w).Encode(crate)
	}))
	defer srv.Close()

	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{SyncURL: srv.URL, Assets: assets, Bad: bad, Downloads: dl, Since: time.Now().Add(-time.Hour).UnixMilli()}
	st = State{Seen: map[string]string{}}
	if !tick(false) {
		t.Fatal("tick did nothing")
	}
	for k, v := range st.Seen {
		t.Log(filepath.Base(strings.Split(k, "|")[0]), "=>", v)
	}
	by := map[string]map[string]any{}
	for _, x := range crate["items"].([]any) {
		m := x.(map[string]any)
		by[m["id"].(string)] = m
	}
	if crate["other"] != "kept" || puts != 1 {
		t.Fatalf("crate doc fields lost or puts=%d", puts)
	}
	a := by["a1"]
	if a["status"] != "got" || a["libraryFile"] != "UKG/Artist A - Closer.flac" || a["cart"].(map[string]any)["status"] != "done" {
		t.Fatalf("a1 not filed: %v", a)
	}
	if _, err := os.Stat(filepath.Join(assets, "UKG", "Artist A - Closer.mp3")); err == nil {
		t.Fatal("low copy not removed")
	}
	if by["b1"]["status"] != "get" {
		t.Fatal("VIP version was filed")
	}
	if c := by["c1"]; c["status"] != "get" || c["lastDownload"] == nil || c["from"] != "upgrade" || !strings.HasPrefix(str(c["libraryFile"]), "BADQUALITY/UKG/") {
		t.Fatalf("low download handled wrong: %v", c)
	}
	if m, _ := filepath.Glob(filepath.Join(bad, "UKG", "C*X - Low One.mp3")); len(m) != 1 {
		t.Fatal("low file not filed in the low-quality folder")
	}
	if m, _ := filepath.Glob(filepath.Join(assets, "UKG", "C*X - Low One.mp3")); len(m) != 0 {
		t.Fatal("low file reached the main DJ folder")
	}
	d := by["d1"]
	if d["libraryFile"] != "House/DJ Echo - Sunrise Groove.flac" {
		t.Fatalf("d1: %v", d)
	}
	if _, err := os.Stat(filepath.Join(bad, "House BADQUALITY", "DJ Echo - Sunrise Groove.mp3")); err == nil {
		t.Fatal("BADQUALITY copy not removed")
	}
	for _, f := range []string{"Random Song.mp3", "Artist B - Night (VIP).wav", "Other Guy - Closer.wav"} {
		if _, err := os.Stat(filepath.Join(dl, f)); err != nil {
			t.Fatal("touched a non-crate file: ", f)
		}
	}
	q, _ := os.ReadFile(filepath.Join(assets, "_Clean Crate", "rekordbox-queue.jsonl"))
	t.Log(string(q))
	s, _ := os.ReadFile(filepath.Join(assets, "_Clean Crate", "companion-status.json"))
	t.Log(string(s))
	var sj map[string]any
	json.Unmarshal(s, &sj)
	if sj["savesPending"].(float64) != 1 || sj["rekordboxPending"].(float64) != 2 {
		t.Fatalf("status counts wrong")
	}
	// second tick: nothing new
	puts = 0
	tick(false)
	if puts != 0 {
		t.Fatal("re-processed files")
	}
}

func TestNoArtistPurchase(t *testing.T) {
	items := []map[string]any{
		{"id": "x", "q": "Some Artist - Dancing Light", "status": "get", "cart": map[string]any{"status": "paid"}},
		{"id": "y", "q": "Other - Dancing Light", "status": "get"},
	}
	m := bestMatch(items, Probe{}, "/d/17283_Dancing_Light_(Original_Mix).wav")
	if m == nil || m["id"] != "x" {
		t.Fatalf("got %v", m)
	}
	if bestMatch(items[1:], Probe{}, "/d/17283_Dancing_Light_(Original_Mix).wav") != nil {
		t.Fatal("matched an unbought track with no artist")
	}
}

func TestNotices(t *testing.T) {
	extraNotices = nil
	root := t.TempDir()
	cfg = Config{Assets: root}
	os.MkdirAll(filepath.Join(root, "_Clean Crate"), 0o755)
	os.WriteFile(filepath.Join(root, "_Clean Crate", "needs-you.md"), []byte("# Needs you\n\n- Open the companion\n\n## Rekordbox: import these\n- UKG/A - B.flac\n- Solve CAPTCHA at https://hypeddit.com/x.\n"), 0o644)
	p := noticesPatch(nil)
	l := p["list"].([]any)
	if len(l) != 3 || l[1].(map[string]any)["text"] != "Rekordbox: import these — UKG/A - B.flac" || l[2].(map[string]any)["url"] != "https://hypeddit.com/x" {
		t.Fatalf("%v", l)
	}
	if noticesPatch([]map[string]any{{"id": "__notices", "list": l}}) != nil {
		t.Fatal("unchanged notices re-saved")
	}
}

func TestTodo(t *testing.T) {
	root := t.TempDir()
	cfg = Config{Assets: root}
	appleCache = map[string]string{normText("B - Like Me"): ""}
	os.MkdirAll(filepath.Join(root, "_Clean Crate"), 0o755)
	os.WriteFile(filepath.Join(root, "_Clean Crate", "playlists.json"), []byte(`{"apple":{"UKG":["Done - Already"]}}`), 0o644)
	os.WriteFile(filepath.Join(root, "_Clean Crate", "playlist-plan-approved.txt"), []byte("*\n"), 0o644)
	items := []map[string]any{
		{"id": "__prefs", "kind": "prefs", "deleted": true, "prefs": map[string]any{"playlists": true}},
		{"id": "a", "q": "A - Add Me", "save": map[string]any{"apple": "https://music.apple.com/us/song/1"}, "genre": "uk garage"},
		{"id": "b", "q": "B - Like Me", "save": map[string]any{"sc": "https://soundcloud.com/b/like"}},
		{"id": "c", "q": "C - Unlike", "unlike": true, "unlikeUrl": "https://soundcloud.com/c/x", "saved": map[string]any{"apple": 1.0}, "save": map[string]any{"apple": "https://music.apple.com/us/song/9"}, "genre": "house"},
		{"id": "d", "q": "D - Not Yet", "unlike": true, "unlikeUrl": "https://soundcloud.com/d/x", "save": map[string]any{"apple": "u"}},
		{"id": "e", "q": "Done - Already", "saved": map[string]any{"apple": 1.0}, "genre": "ukg"},
		{"id": "f", "q": "F - Cart", "cart": map[string]any{"status": "queued", "store": "Beatport", "url": "https://bp/x"}},
		{"id": "lm", "kind": "libmove", "deleted": true, "status": "approved", "q": "G - Move", "appleInLibrary": true, "scUrl": "https://soundcloud.com/g/x"},
		{"id": "lp", "kind": "libmove", "deleted": true, "status": "preview", "q": "H - Wait"},
	}
	got := map[string]string{}
	for _, x := range buildTodo(items) {
		got[x.ID+":"+x.Type] = x.List
	}
	want := []string{"a:apple_add", "b:sc_like", "c:sc_unlike", "c:playlist_add", "d:apple_add", "f:cart_add", "lm:sc_unlike"}
	for _, w := range want {
		if _, ok := got[w]; !ok {
			t.Fatalf("missing %s in %v", w, got)
		}
	}
	for _, bad := range []string{"d:sc_unlike", "e:playlist_add", "lp:sc_unlike", "a:playlist_add"} {
		if _, ok := got[bad]; ok {
			t.Fatalf("unexpected %s", bad)
		}
	}
	if got["c:playlist_add"] != "Clean Crate · House" {
		t.Fatal(got["c:playlist_add"])
	}
}

func TestExtensionEndpoints(t *testing.T) {
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "_Clean Crate"), 0o755)
	crate := map[string]any{"items": []any{
		map[string]any{"id": "a", "q": "A - Add", "save": map[string]any{"apple": "https://music.apple.com/us/song/1"}},
		map[string]any{"id": "u", "q": "U - Gone", "unlike": true, "unlikeUrl": "https://soundcloud.com/u/x", "saved": map[string]any{"apple": 1.0, "sc": 1.0}},
	}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" {
			json.NewDecoder(r.Body).Decode(&crate)
			return
		}
		json.NewEncoder(w).Encode(crate)
	}))
	defer srv.Close()
	cfg = Config{SyncURL: srv.URL, Assets: root}
	dataDir = root
	_, items, _ := getCrate()
	currentItems = items
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { extensionHandler(w, r) })
	// no fresh library reads yet: library changes wait, reads go first
	rr0 := httptest.NewRecorder()
	req0 := httptest.NewRequest("GET", "/todo", nil)
	req0.Header.Set("Origin", "chrome-extension://abc")
	h(rr0, req0)
	if strings.Contains(rr0.Body.String(), "apple_add") || !strings.Contains(rr0.Body.String(), "library_apple") {
		t.Fatal("changes before a fresh read: " + rr0.Body.String())
	}
	saveSnap("apple", []libSong{{A: "X", T: "Y"}})
	saveSnap("sc", []libSong{{A: "U", T: "Gone"}})
	// a web page can't use it
	rr := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/todo", nil)
	req.Header.Set("Origin", "https://evil.example")
	h(rr, req)
	if rr.Code != 403 {
		t.Fatal("web page allowed")
	}
	rr = httptest.NewRecorder()
	req = httptest.NewRequest("GET", "/todo", nil)
	req.Header.Set("Origin", "chrome-extension://abc")
	h(rr, req)
	if !strings.Contains(rr.Body.String(), "apple_add") || !strings.Contains(rr.Body.String(), "sc_unlike") {
		t.Fatal(rr.Body.String())
	}
	for _, body := range []string{`{"id":"a","type":"apple_add","ok":true}`, `{"id":"u","type":"sc_unlike","ok":true}`} {
		rr = httptest.NewRecorder()
		req = httptest.NewRequest("POST", "/result", strings.NewReader(body))
		req.Header.Set("Origin", "chrome-extension://abc")
		h(rr, req)
		if rr.Code != 200 {
			t.Fatal(rr.Body.String())
		}
	}
	by := map[string]map[string]any{}
	for _, x := range crate["items"].([]any) {
		m := x.(map[string]any)
		by[m["id"].(string)] = m
	}
	if by["a"]["saved"].(map[string]any)["apple"] == nil {
		t.Fatal("apple save not recorded")
	}
	if by["u"]["unlike"] != nil || by["u"]["saved"].(map[string]any)["sc"] != nil || by["u"]["saved"].(map[string]any)["scRemovedAt"] == nil {
		t.Fatalf("unlike not recorded: %v", by["u"])
	}
	if len(buildTodo(currentItems)) != 0 {
		t.Fatalf("todo not cleared: %v", buildTodo(currentItems))
	}
}

func TestWeeklyScan(t *testing.T) {
	root := t.TempDir()
	assets, bad := filepath.Join(root, "A"), filepath.Join(root, "B")
	for _, d := range []string{filepath.Join(assets, "UKG"), filepath.Join(assets, "_Clean Crate"), filepath.Join(bad, "UKG BADQUALITY")} {
		os.MkdirAll(d, 0o755)
	}
	noise := []string{"-f", "lavfi", "-i", "anoisesrc=d=40:c=white:r=44100:a=0.3", "-ac", "2"}
	gen(t, filepath.Join(assets, "UKG", "Lowman - Low Tune.mp3"), append(noise, "-b:a", "128k", "-af", "lowpass=f=15000")...)
	gen(t, filepath.Join(assets, "UKG", "Goodman - Good Tune.flac"), noise...)
	gen(t, filepath.Join(assets, "UKG", "Crater - Wanted One.flac"), noise...)
	gen(t, filepath.Join(bad, "UKG BADQUALITY", "Goodman - Good Tune.mp3"), append(noise, "-b:a", "128k", "-af", "lowpass=f=15000")...)
	gen(t, filepath.Join(bad, "UKG BADQUALITY", "Okayman - Only Here.flac"), noise...)
	crate := map[string]any{"items": []any{map[string]any{"id": "w", "q": "Crater - Wanted One", "status": "get"}}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" {
			json.NewDecoder(r.Body).Decode(&crate)
			return
		}
		json.NewEncoder(w).Encode(crate)
	}))
	defer srv.Close()
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{SyncURL: srv.URL, Assets: assets, Bad: bad}
	if err := weeklyScan(); err != nil {
		t.Fatal(err)
	}
	var w map[string]any
	var ups []map[string]any
	for _, x := range crate["items"].([]any) {
		m := x.(map[string]any)
		if m["id"] == "w" {
			w = m
		} else {
			ups = append(ups, m)
		}
	}
	if w["status"] != "got" || w["libraryFile"] != "UKG/Crater - Wanted One.flac" {
		t.Fatalf("crate track not matched: %v", w)
	}
	qs := map[string]bool{}
	for _, u := range ups {
		qs[str(u["q"])] = true
	}
	if len(ups) != 2 || !qs["Lowman - Low Tune"] || !qs["Okayman - Only Here"] {
		t.Fatalf("upgrades: %v", ups)
	}
	if _, err := os.Stat(filepath.Join(bad, "UKG BADQUALITY", "Goodman - Good Tune.mp3")); err == nil {
		t.Fatal("BADQUALITY duplicate not removed")
	}
	if scanDue() {
		t.Fatal("scan still due after running")
	}
}

func anlzWith(path string) []byte {
	var b bytes.Buffer
	b.WriteString("PMAI")
	binary.Write(&b, binary.BigEndian, uint32(28))
	binary.Write(&b, binary.BigEndian, uint32(0))
	b.Write(make([]byte, 16))
	u := utf16.Encode([]rune(path + "\x00"))
	binary.Write(&b, binary.BigEndian, []byte("PPTH"))
	binary.Write(&b, binary.BigEndian, uint32(16))
	binary.Write(&b, binary.BigEndian, uint32(16+2*len(u)))
	binary.Write(&b, binary.BigEndian, uint32(2*len(u)))
	binary.Write(&b, binary.BigEndian, u)
	return b.Bytes()
}

func TestRekordboxBridge(t *testing.T) {
	root := t.TempDir()
	assets, bad, anlz := filepath.Join(root, "A"), filepath.Join(root, "B"), filepath.Join(root, "anlz")
	for _, d := range []string{filepath.Join(assets, "UKG"), filepath.Join(assets, "_Clean Crate"), filepath.Join(bad, "UKG BADQUALITY")} {
		os.MkdirAll(d, 0o755)
	}
	have := filepath.Join(assets, "UKG", "Old - Imported.mp3")
	newOne := filepath.Join(assets, "UKG", "New & Co - Fresh Tune.flac")
	low := filepath.Join(bad, "UKG BADQUALITY", "Low - Filed.mp3")
	mine := filepath.Join(bad, "UKG BADQUALITY", "Mine - Untouched.mp3")
	for _, f := range []string{have, newOne, low, mine} {
		os.WriteFile(f, []byte("x"), 0o644)
	}
	os.WriteFile(filepath.Join(assets, "_Clean Crate", "rekordbox-queue.jsonl"),
		[]byte(`{"at":"`+time.Now().UTC().Format(time.RFC3339)+`","import":"BADQUALITY/UKG BADQUALITY/Low - Filed.mp3","low":true}`+"\n"), 0o644)
	os.MkdirAll(filepath.Join(anlz, "P001", "0001"), 0o755)
	os.WriteFile(filepath.Join(anlz, "P001", "0001", "ANLZ0000.DAT"), anlzWith(have), 0o644)
	t.Setenv("CC_RB_ANLZ", anlz)
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{Assets: assets, Bad: bad}
	if n := rekordboxSync(nil, true); n != 2 {
		t.Fatalf("waiting = %d, want 2", n)
	}
	x, _ := os.ReadFile(filepath.Join(assets, "_Clean Crate", "rekordbox.xml"))
	xs := string(x)
	t.Log(xs)
	if strings.Contains(xs, "Imported") || strings.Contains(xs, "Untouched") || !strings.Contains(xs, "Clean Crate · UKG") ||
		!strings.Contains(xs, "Clean Crate · Low quality") || !strings.Contains(xs, "New%20&amp;%20Co") {
		t.Fatal("xml content wrong")
	}
	var v any
	if err := xml.Unmarshal(x, &v); err != nil {
		t.Fatal("xml does not parse: ", err)
	}
	if len(extraNotices) != 1 {
		t.Fatal("no bell note")
	}
	// once Rekordbox has analyzed the new track it drops out
	os.MkdirAll(filepath.Join(anlz, "P001", "0002"), 0o755)
	os.WriteFile(filepath.Join(anlz, "P001", "0002", "ANLZ0000.DAT"), anlzWith(newOne), 0o644)
	if n := rekordboxSync(nil, true); n != 1 {
		t.Fatalf("after import waiting = %d, want 1", n)
	}
	// other DJ software: no Rekordbox list, no note
	items := []map[string]any{{"id": "__prefs", "prefs": map[string]any{"dj": "traktor"}}}
	if n := rekordboxSync(items, true); n != 0 || len(extraNotices) != 0 {
		t.Fatal("ran for traktor")
	}
}

func TestGiveUp(t *testing.T) {
	dataDir = t.TempDir()
	cfg = Config{}
	for k := 0; k < giveUpAfter-1; k++ {
		noteResult("playlist_add", "x1", "sc", "Clean Crate · UKG", "A - B", "no playlist box", "https://soundcloud.com/a/b", false)
	}
	if givenUp("playlist_add", "x1", "sc") || len(giveUpNotices()) != 0 {
		t.Fatal("gave up too early")
	}
	noteResult("playlist_add", "x1", "sc", "Clean Crate · UKG", "A - B", "no playlist box", "", false)
	if !givenUp("playlist_add", "x1", "sc") {
		t.Fatal("did not give up")
	}
	n := giveUpNotices()
	if len(n) != 1 || n[0]["url"] != "https://soundcloud.com/a/b" {
		t.Fatalf("notice: %v", n)
	}
	noteResult("playlist_add", "x1", "sc", "", "", "", "", true)
	if givenUp("playlist_add", "x1", "sc") {
		t.Fatal("success did not clear")
	}
	noteResult("playlist_add", "x2", "apple", "P", "C - D", "not_ready", "", false)
	if len(loadFails()) != 0 {
		t.Fatal("not_ready counted as failure")
	}
}

func TestScanNoDuplicateUpgrades(t *testing.T) {
	root := t.TempDir()
	assets, bad := filepath.Join(root, "A"), filepath.Join(root, "B")
	for _, d := range []string{filepath.Join(assets, "UKG"), filepath.Join(assets, "_Clean Crate"), filepath.Join(bad, "UKG BADQUALITY")} {
		os.MkdirAll(d, 0o755)
	}
	noise := []string{"-f", "lavfi", "-i", "anoisesrc=d=40:c=white:r=44100:a=0.3", "-ac", "2", "-b:a", "128k", "-af", "lowpass=f=15000"}
	gen(t, filepath.Join(assets, "UKG", "Crvvcks - On My Mind.mp3"), noise...)
	gen(t, filepath.Join(bad, "UKG BADQUALITY", "Crvvcks - On My Mind.mp3"), noise...)
	gen(t, filepath.Join(bad, "UKG BADQUALITY", "Newby - Fresh One.mp3"), noise...)
	crate := map[string]any{"items": []any{
		map[string]any{"id": "am1", "q": "Crvvcks - On My Mind", "status": "got", "libraryFile": "UKG/elsewhere.mp3"},
		map[string]any{"id": "upold1", "q": "Crvvcks - On My Mind", "status": "get", "from": "upgrade", "libraryFile": "BADQUALITY/UKG BADQUALITY/Crvvcks - On My Mind.mp3"},
	}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" {
			json.NewDecoder(r.Body).Decode(&crate)
			return
		}
		json.NewEncoder(w).Encode(crate)
	}))
	defer srv.Close()
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{SyncURL: srv.URL, Assets: assets, Bad: bad}
	if err := weeklyScan(); err != nil {
		t.Fatal(err)
	}
	live := map[string]map[string]any{}
	for _, x := range crate["items"].([]any) {
		m := x.(map[string]any)
		if d, _ := m["deleted"].(bool); !d {
			live[str(m["q"])+"|"+str(m["id"])] = m
		}
	}
	n := 0
	for k := range live {
		if strings.HasPrefix(k, "Crvvcks - On My Mind|") {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("On My Mind records: %d (%v)", n, live)
	}
	fresh := 0
	for k := range live {
		if strings.HasPrefix(k, "Newby - Fresh One|") {
			fresh++
		}
	}
	if fresh != 1 {
		t.Fatalf("new song upgrades: %d", fresh)
	}
}

func TestAppleFirstNoDoubleSave(t *testing.T) {
	dataDir = t.TempDir()
	cfg = Config{Assets: t.TempDir()}
	os.MkdirAll(filepath.Join(cfg.Assets, "_Clean Crate"), 0o755)
	appleCache = nil
	saveJSON(filepath.Join(cfg.Assets, "_Clean Crate", "apple-urls.json"), map[string]string{
		normText("Deadmau5 - Pomegranate"):                 "https://music.apple.com/us/song/9",
		normText("Nobody - Only On SC"):                    "",
		normText("Sewerslvt / Cynthoni - Ecifircas (VIP)"): "",
	})
	items := []map[string]any{
		{"id": "ub1", "q": "Sewerslvt - Ecifircas", "saved": map[string]any{"apple": 1.0}},
		{"id": "sc2", "q": "Sewerslvt / Cynthoni - Ecifircas", "status": "get", "save": map[string]any{"sc": "https://soundcloud.com/s/e"}},
		{"id": "sc3", "q": "Sewerslvt / Cynthoni - Ecifircas (VIP)", "status": "get", "save": map[string]any{"sc": "https://soundcloud.com/s/v"}},
		{"id": "sc4", "q": "Deadmau5 - Pomegranate", "status": "get", "save": map[string]any{"sc": "https://soundcloud.com/d/p"}},
		{"id": "sc5", "q": "Nobody - Only On SC", "status": "get", "save": map[string]any{"sc": "https://soundcloud.com/n/o"}},
		{"id": "sc6", "q": "Sewerslvt - Ecifircas", "status": "get", "save": map[string]any{"sc": "https://soundcloud.com/s/e2"}, "saved": map[string]any{"sc": 2.0}},
	}
	got := map[string]bool{}
	for _, x := range buildTodo(items) {
		got[x.ID+"|"+x.Type] = true
	}
	if got["sc2|sc_like"] || got["sc6|sc_like"] {
		t.Fatal("liked on SoundCloud a song already in Apple Music")
	}
	if !got["sc3|sc_like"] {
		t.Fatal("a different version (VIP) should still be saved")
	}
	if got["sc4|sc_like"] || !got["sc4|apple_add"] {
		t.Fatal("song on Apple Music should go to Apple, not SoundCloud")
	}
	if !got["sc5|sc_like"] {
		t.Fatal("song not on Apple Music should be liked")
	}
	if !got["sc6|sc_unlike"] {
		t.Fatal("SoundCloud like of a song already in Apple Music should be undone")
	}
}

func TestLibraryMirror(t *testing.T) {
	root := t.TempDir()
	assets, bad := filepath.Join(root, "A"), filepath.Join(root, "B")
	for _, d := range []string{filepath.Join(assets, "UKG"), filepath.Join(assets, "_Clean Crate"), filepath.Join(bad, "UKG BADQUALITY")} {
		os.MkdirAll(d, 0o755)
	}
	for _, f := range []string{filepath.Join(assets, "UKG", "MPH - Warlord.flac"), filepath.Join(assets, "UKG", "Efan - Spark Up.mp3"), filepath.Join(bad, "UKG BADQUALITY", "Dunne - Prima.mp3")} {
		os.WriteFile(f, []byte("x"), 0o644)
	}
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{Assets: assets, Bad: bad}
	appleCache = map[string]string{normText("Efan - Spark Up"): "https://music.apple.com/us/song/5"}
	saveSnap("apple", []libSong{{T: "Warlord", A: "MPH"}, {T: "Only In Apple", A: "Someone"}, {T: "Prima", A: "dunne"}})
	saveSnap("sc", []libSong{{T: "dunne - prima", A: "dunne", U: "https://soundcloud.com/dunne/prima"}, {T: "Liked Elsewhere", A: "Other", U: "https://soundcloud.com/o/l"}})
	items := []map[string]any{{"id": "__prefs", "kind": "prefs", "prefs": map[string]any{}},
		// "Add to Apple Music" only offers files that are in his DJ software's playlists
		{"id": "__rbexport", "kind": "rbexport", "v": 2.0, "tracks": map[string]any{"t1": []any{"", 0.0, 0.0, "Efan", "Spark Up", `C:\Music\UKG\Efan - Spark Up.mp3`}},
			"playlists": []any{map[string]any{"n": "UKG", "t": []any{"t1"}}}}}
	rep := buildMirror(items)
	c := rep["counts"].(map[string]any)
	if c["get"] != 2 || c["add"] != 1 || c["unlike"] != 1 {
		t.Fatalf("counts %v (get %v add %v unlike %v)", c, rep["get"], rep["add"], rep["unlike"])
	}
	// nothing happens until he approves
	p := map[string]map[string]any{}
	mirrorPatches(items, p)
	for id := range p {
		if id != "__mirror" && !strings.HasPrefix(id, "lu") { // duplicate unlikes are automatic since Dec 4
			t.Fatalf("acted without approval: %s", id)
		}
	}
	items = append(items, map[string]any{"id": "__mirror", "kind": "mirror", "approve": map[string]any{"get": 1.0, "add": 1.0, "unlike": 1.0}})
	p = map[string]map[string]any{}
	mirrorPatches(items, p)
	var gets, adds, unlikes int
	for id, x := range p {
		switch {
		case strings.HasPrefix(id, "lg"):
			gets++
		case strings.HasPrefix(id, "la"):
			adds++
			if str(sub(x, "save")["apple"]) == "" {
				t.Fatal("add without Apple link")
			}
		case strings.HasPrefix(id, "lu"):
			unlikes++
			if x["unlike"] != true || x["unlikeUrl"] != "https://soundcloud.com/dunne/prima" {
				t.Fatalf("unlike record %v", x)
			}
		}
	}
	if gets != 2 || adds != 1 || unlikes != 1 {
		t.Fatalf("approved actions get %d add %d unlike %d", gets, adds, unlikes)
	}
}

func TestSetupPairing(t *testing.T) {
	root := t.TempDir()
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("code") == "ABC-123" {
			json.NewEncoder(w).Encode(map[string]string{"key": "kkkkkkkkkkkkkkkkkkkkkkkkkk"})
			return
		}
		w.WriteHeader(404)
		json.NewEncoder(w).Encode(map[string]string{"error": "That code is wrong or has expired."})
	}))
	defer srv.Close()
	helperURL = srv.URL
	cfg = Config{}
	setupDone = make(chan struct{})
	post := func(code string) string {
		f := url.Values{"code": {code}, "assets": {filepath.Join(root, "DJ")}, "bad": {filepath.Join(root, "DJ low")}, "dl": {root}}
		req := httptest.NewRequest("POST", "/setup", strings.NewReader(f.Encode()))
		req.Header.Set("content-type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		setupHandler(w, req)
		return w.Body.String()
	}
	if b := post("XYZ-999"); !strings.Contains(b, "wrong or has expired") || cfg.SyncURL != "" {
		t.Fatal("bad code accepted")
	}
	if b := post("ABC-123"); !strings.Contains(b, "Connected") {
		t.Fatal("good code refused")
	}
	select {
	case <-setupDone:
	default:
		t.Fatal("setup not signalled")
	}
	if !strings.HasSuffix(cfg.SyncURL, "/sync?key=kkkkkkkkkkkkkkkkkkkkkkkkkk") || cfg.Assets != filepath.Join(root, "DJ") {
		t.Fatalf("config %+v", cfg)
	}
	if _, err := os.Stat(filepath.Join(root, "DJ low")); err != nil {
		t.Fatal("folders not created")
	}
	var saved Config
	loadJSON(filepath.Join(dataDir, "config.json"), &saved)
	if saved.SyncURL != cfg.SyncURL {
		t.Fatal("config not saved")
	}
}

func TestLibraryRemovals(t *testing.T) {
	root := t.TempDir()
	assets := filepath.Join(root, "A")
	os.MkdirAll(filepath.Join(assets, "UKG"), 0o755)
	os.MkdirAll(filepath.Join(assets, "_Clean Crate"), 0o755)
	os.WriteFile(filepath.Join(assets, "UKG", "Kept - Downloaded.mp3"), []byte("x"), 0o644)
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{Assets: assets, Bad: filepath.Join(root, "B")}
	appleCache = map[string]string{}
	base := []libSong{{T: "Downloaded", A: "Kept"}, {T: "Not Yet", A: "Wanted"}, {T: "Dupe", A: "Ours"}}
	for k := 0; k < 20; k++ {
		base = append(base, libSong{T: fmt.Sprintf("Filler %d", k), A: "Band"})
	}
	saveSnap("apple", base)
	saveSnap("sc", []libSong{{T: "Ours - Dupe", A: "Ours", U: "https://soundcloud.com/o/d"}})
	noteOurRemoval("sc", "Ours - Dupe") // Clean Crate unliked it
	// he removes "Downloaded" and "Not Yet" from Apple Music; Clean Crate's unlike empties SoundCloud
	saveSnap("apple", append([]libSong{{T: "Dupe", A: "Ours"}}, base[3:]...))
	saveSnap("sc", []libSong{})
	items := []map[string]any{
		{"id": "a", "q": "Kept - Downloaded", "status": "got", "libraryFile": "UKG/Kept - Downloaded.mp3"},
		{"id": "b", "q": "Wanted - Not Yet", "status": "get"},
		{"id": "c", "q": "Band - Filler 3", "status": "get"},
	}
	p := map[string]map[string]any{}
	mirrorPatches(items, p)
	if p["b"] == nil || p["b"]["deleted"] != true {
		t.Fatalf("removed, not downloaded: should leave the crate: %v", p["b"])
	}
	if p["a"] != nil {
		t.Fatal("downloaded song touched")
	}
	if p["c"] != nil {
		t.Fatal("song still in library touched")
	}
	rep := p["__mirror"]
	for _, x := range rep["add"].([]any) {
		if strings.Contains(str(x.(map[string]any)["q"]), "Downloaded") {
			t.Fatal("offered to re-add a song he removed")
		}
	}
	// a broken read (much smaller) changes nothing
	saveSnap("apple", base[:3])
	var rem map[string]removal
	loadJSON(removedPath(), &rem)
	if len(rem) != 2 {
		t.Fatalf("removals after a broken read: %v", rem)
	}
}

func anlzWithGrid(path string, bpm100 uint16) []byte {
	b := bytes.NewBuffer(anlzWith(path))
	b.WriteString("PQTZ")
	n := 8
	binary.Write(b, binary.BigEndian, uint32(24))
	binary.Write(b, binary.BigEndian, uint32(24+8*n))
	binary.Write(b, binary.BigEndian, uint32(0))
	binary.Write(b, binary.BigEndian, uint32(0x80000))
	binary.Write(b, binary.BigEndian, uint32(n))
	for k := 0; k < n; k++ {
		binary.Write(b, binary.BigEndian, uint16(k%4+1))
		binary.Write(b, binary.BigEndian, bpm100)
		binary.Write(b, binary.BigEndian, uint32(k*450))
	}
	return b.Bytes()
}

func TestLibraryIndexAndSets(t *testing.T) {
	root := t.TempDir()
	assets, bad, anlz, docs := filepath.Join(root, "A"), filepath.Join(root, "B"), filepath.Join(root, "anlz"), filepath.Join(root, "docs")
	for _, d := range []string{filepath.Join(assets, "UKG"), filepath.Join(assets, "_Clean Crate"), filepath.Join(bad, "UKG BADQUALITY"), docs, filepath.Join(anlz, "P1")} {
		os.MkdirAll(d, 0o755)
	}
	a := filepath.Join(assets, "UKG", "Oppidan - Night Bus.mp3")
	bfile := filepath.Join(assets, "UKG", "MPH - Raw.mp3")
	low := filepath.Join(bad, "UKG BADQUALITY", "Efan - Rip.mp3")
	gen(t, a, "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-metadata", "artist=Oppidan", "-metadata", "title=Night Bus", "-metadata", "TKEY=8A", "-b:a", "320k")
	gen(t, bfile, "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-metadata", "artist=MPH", "-metadata", "title=Raw", "-metadata", "TBPM=134", "-b:a", "320k")
	gen(t, low, "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-b:a", "96k")
	os.WriteFile(filepath.Join(anlz, "P1", "ANLZ0000.DAT"), anlzWithGrid(a, 13600), 0o644)
	// his Rekordbox collection export, twice (plays since the earlier one count as "lately")
	exp := func(plays int) {
		x := `<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="rekordbox" Version="7.0.0" Company="AlphaTheta"/>` +
			`<COLLECTION Entries="2"><TRACK TrackID="1" Name="Night Bus" Artist="Oppidan" AverageBpm="136.00" Tonality="Am" PlayCount="` + strconv.Itoa(plays) + `" Location="file://localhost/` + filepath.ToSlash(a) + `"/>` +
			`<TRACK TrackID="2" Name="Raw" Artist="MPH" AverageBpm="134.00" Tonality="Fm" PlayCount="2" Location="file://localhost/x/MPH%20-%20Raw.mp3"/></COLLECTION>` +
			`<PLAYLISTS><NODE Type="0" Name="ROOT" Count="0"></NODE></PLAYLISTS></DJ_PLAYLISTS>`
		os.WriteFile(filepath.Join(docs, "collection.xml"), []byte(x), 0o644)
	}
	exp(3)
	t.Setenv("CC_RB_ANLZ", anlz)
	t.Setenv("CC_RB_EXPORT_DIR", docs)
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	cfg = Config{Assets: assets, Bad: bad}
	tagsCache = nil
	p0 := map[string]map[string]any{}
	rb := rbExportPatch(nil, p0)
	if rb == nil || p0["__rbexport"] == nil {
		t.Fatal("collection export not picked up")
	}
	rec := buildLibrary(nil, rb)
	tr := rec["tracks"].([]libEntry)
	if len(tr) != 3 {
		t.Fatalf("tracks %d", len(tr))
	}
	by := map[string]libEntry{}
	for _, e := range tr {
		by[e.T] = e
	}
	if e := by["Night Bus"]; e.B != 136 || e.K != "Am" || e.P != 3 || e.X != 1 || e.N != "UKG" {
		t.Fatalf("night bus %+v", e)
	}
	if e := by["Raw"]; e.B != 134 || e.K != "Fm" || e.X != 0 {
		t.Fatalf("raw %+v", e)
	}
	if e := by["Efan - Rip"]; e.G != "low" && by["Rip"].G != "low" {
		t.Fatalf("low file not marked: %+v", tr)
	}
	pl := rec["played"].(map[string]any)
	if pl["span"] != "all time, recent tracks counting most" || pl["artists"].([]map[string]any)[0]["a"] != "Oppidan" {
		t.Fatalf("played %v", pl)
	}
	// a month later he exports again: only plays since then count as "lately"
	exp(4)
	later := time.Now().Add(30 * 24 * time.Hour)
	os.Chtimes(filepath.Join(docs, "collection.xml"), later, later)
	p0 = map[string]map[string]any{}
	rb["id"] = "__rbexport"
	rb2 := rbExportPatch([]map[string]any{rb}, p0)
	if p0["__rbexport"] == nil {
		t.Fatal("newer export not picked up")
	}
	rec = buildLibrary(nil, rb2)
	pl = rec["played"].(map[string]any)
	if pl["span"] != "in the last 30 days" || len(pl["tracks"].([]map[string]any)) != 1 || pl["tracks"].([]map[string]any)[0]["n"] != 1 {
		t.Fatalf("deltas %v", pl)
	}
	// the same file again: nothing new
	p0 = map[string]map[string]any{}
	rb2["id"] = "__rbexport"
	rbExportPatch([]map[string]any{rb2}, p0)
	if p0["__rbexport"] != nil {
		t.Fatal("re-read an unchanged export")
	}
	// the index goes into the crate, and only again when it changes
	patches := map[string]map[string]any{}
	lastLib = time.Time{}
	libraryPatch(nil, patches, true)
	if patches["__library"] == nil {
		t.Fatal("no library record")
	}
	cur := map[string]any{"id": "__library"}
	for k, v := range patches["__library"] {
		cur[k] = v
	}
	var back map[string]any
	json.Unmarshal(mustJSON(cur), &back)
	patches = map[string]map[string]any{}
	libraryPatch([]map[string]any{back}, patches, true)
	if patches["__library"] != nil {
		t.Fatal("rewrote an unchanged library")
	}

	// set prep: export a set
	home := filepath.Join(root, "home")
	os.MkdirAll(filepath.Join(home, "Music", "_Serato_"), 0o755)
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	items := []map[string]any{{"id": "set1", "kind": "set", "deleted": true, "name": "Friday: warm up", "exportReq": float64(5),
		"tracks": []any{map[string]any{"r": "UKG/Oppidan - Night Bus.mp3", "q": "Oppidan - Night Bus"},
			map[string]any{"r": "BADQUALITY/UKG BADQUALITY/Efan - Rip.mp3", "q": "Efan - Rip"},
			map[string]any{"r": "UKG/Gone - Missing.mp3", "q": "Gone - Missing"}}}}
	patches = map[string]map[string]any{}
	setsPatch(items, patches)
	p := patches["set1"]
	if p == nil || p["exported"] != float64(5) {
		t.Fatalf("set not exported: %v", p)
	}
	info := p["exportInfo"].(map[string]any)
	if info["serato"] != true || len(info["missing"].([]string)) != 1 {
		t.Fatalf("info %v", info)
	}
	m, _ := os.ReadFile(filepath.Join(assets, "_Clean Crate", "Sets", "Friday warm up.m3u8"))
	if !strings.Contains(string(m), "Night Bus.mp3") || !strings.Contains(string(m), "Efan - Rip.mp3") {
		t.Fatalf("m3u: %s", m)
	}
	cr, _ := os.ReadFile(filepath.Join(home, "Music", "_Serato_", "Subcrates", "Clean Crate%%Friday warm up.crate"))
	if !bytes.HasPrefix(cr, []byte("vrsn")) || !bytes.Contains(cr, utf16be("Night Bus.mp3")) {
		t.Fatal("serato crate wrong")
	}
	// rekordbox.xml carries the set as a playlist, already-analyzed tracks included
	rekordboxSync(items, true)
	x, _ := os.ReadFile(filepath.Join(assets, "_Clean Crate", "rekordbox.xml"))
	var v any
	if err := xml.Unmarshal(x, &v); err != nil || !strings.Contains(string(x), "Clean Crate Sets") || !strings.Contains(string(x), "Friday: warm up") || !strings.Contains(string(x), "Night%20Bus") {
		t.Fatalf("xml: %v\n%s", err, x)
	}
	// once exported, nothing more to do
	items[0]["exported"] = float64(5)
	if setsPending(items) {
		t.Fatal("still pending")
	}
}

func TestDJSourcesKeysStrays(t *testing.T) {
	root := t.TempDir()
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	// Rekordbox collection: a local file, a streaming track, a playlist with both
	x := `<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="rekordbox"/><COLLECTION Entries="3">` +
		`<TRACK TrackID="1" Name="Tune" Artist="A" AverageBpm="133.00" Tonality="Ebm" PlayCount="2" Genre="UK Garage" Location="file://localhost/C:/Users/x/OneDrive/Desktop/A%20-%20Tune.mp3"/>` +
		`<TRACK TrackID="2" Name="Stream" Artist="B" AverageBpm="0" Tonality="" PlayCount="5" Location="file://localhost/spotify:track:abc"/>` +
		`<TRACK TrackID="3" Name="NOISE" Artist="" AverageBpm="0" PlayCount="9" Location="file://localhost/C:/Users/x/Music/rekordbox/Sampler/NOISE.wav"/>` +
		`</COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT" Count="2"><NODE Name="FUNRUN 10/16" Type="1" KeyType="0" Entries="2"><TRACK Key="1"/><TRACK Key="2"/></NODE>` +
		`<NODE Name="Empty" Type="1" KeyType="0" Entries="0"/></NODE></PLAYLISTS></DJ_PLAYLISTS>`
	rec, err := parseRBCollection(strings.NewReader(x))
	if err != nil {
		t.Fatal(err)
	}
	if len(rec["streaming"].([]any)) != 1 || len(rec["playlists"].([]any)) != 1 {
		t.Fatalf("rec %v", rec)
	}
	pl := rec["playlists"].([]any)[0].(map[string]any)
	if pl["n"] != "FUNRUN 10/16" || len(pl["t"].([]any)) != 2 || pl["t"].([]any)[1] != "~0" {
		t.Fatalf("playlist %v", pl)
	}
	tr := rec["tracks"].(map[string]any)["a - tune.mp3"].([]any)
	if tr[0] != "Ebm" || tr[5] != "C:/Users/x/OneDrive/Desktop/A - Tune.mp3" || tr[6] != "UK Garage" {
		t.Fatalf("track %v", tr)
	}
	var back map[string]any
	jsonRoundTrip(rec, &back)
	summ := playedSummary(rbRecordTracks(back), nil, 0, "rekordbox", map[string]bool{})
	if strings.Contains(fmt.Sprint(summ), "NOISE") || summ["artists"].([]map[string]any)[0]["a"] != "B" {
		t.Fatalf("sampler counted as played: %v", summ)
	}

	// streaming-only tracks become upgrades, playlist ones flagged; not again once in the crate
	cfg = Config{Assets: filepath.Join(root, "noassets")}
	spp := map[string]map[string]any{}
	streamingPatch(nil, back, spp)
	if len(spp) != 1 {
		t.Fatalf("streaming patches %v", spp)
	}
	for _, p := range spp {
		if p["q"] != "B - Stream" || p["from"] != "upgrade" || p["priority"] != true || p["have"] != "streaming only (Spotify)" {
			t.Fatalf("streaming %v", p)
		}
	}
	sp2 := map[string]map[string]any{}
	streamingPatch([]map[string]any{{"id": "x", "q": "B - Stream (Original Mix)", "status": "get"}}, back, sp2)
	if len(sp2) != 0 {
		t.Fatal("added twice")
	}

	// Traktor
	nml := filepath.Join(root, "collection.nml")
	os.WriteFile(nml, []byte(`<NML VERSION="19"><COLLECTION ENTRIES="2"><ENTRY TITLE="Raw" ARTIST="MPH"><LOCATION DIR="/:Music/:" FILE="MPH - Raw.mp3" VOLUME="C:"/><INFO PLAYCOUNT="7" KEY="9m"/><TEMPO BPM="134.000000"/><MUSICAL_KEY VALUE="21"/></ENTRY>`+
		`<ENTRY TITLE="Two" ARTIST="X"><LOCATION FILE="X - Two.flac"/><INFO PLAYCOUNT="1"/><TEMPO BPM="138"/><MUSICAL_KEY VALUE="9"/></ENTRY></COLLECTION></NML>`), 0o644)
	tk, err := readTraktor(nml)
	if err != nil || tk["mph - raw.mp3"].P != 7 || tk["mph - raw.mp3"].B != 134 || tk["mph - raw.mp3"].K != "9m" || tk["x - two.flac"].K != "A" {
		t.Fatalf("traktor %v %v", tk, err)
	}
	// VirtualDJ
	vdj := filepath.Join(root, "database.xml")
	os.WriteFile(vdj, []byte(`<VirtualDJ_Database Version="2023"><Song FilePath="C:\Music\Efan - Rip.mp3" FileSize="1"><Tags Author="Efan" Title="Rip" Bpm="0.4444444" Key="Am"/><Infos PlayCount="4"/></Song></VirtualDJ_Database>`), 0o644)
	vd, err := readVirtualDJ(vdj)
	if err != nil || vd["efan - rip.mp3"].P != 4 || int(vd["efan - rip.mp3"].B+0.5) != 135 || vd["efan - rip.mp3"].K != "Am" {
		t.Fatalf("vdj %v %v", vd, err)
	}
	// Serato history: two sessions, the same file twice
	sess := filepath.Join(root, "sessions")
	os.MkdirAll(sess, 0o755)
	field := func(id uint32, s string) []byte {
		var b bytes.Buffer
		u := utf16.Encode([]rune(s))
		binary.Write(&b, binary.BigEndian, id)
		binary.Write(&b, binary.BigEndian, uint32(2*len(u)))
		binary.Write(&b, binary.BigEndian, u)
		return b.Bytes()
	}
	entry := func(path string) []byte {
		adat := append(field(6, "Title"), field(2, path)...)
		return seratoTag("oent", seratoTag("adat", adat))
	}
	os.WriteFile(filepath.Join(sess, "1.session"), append(seratoTag("vrsn", utf16be("2.0/Serato Scratch LIVE Review")), entry("C:/Music/MPH - Raw.mp3")...), 0o644)
	os.WriteFile(filepath.Join(sess, "2.session"), append(entry("C:/Music/MPH - Raw.mp3"), entry("C:/Music/X - Two.flac")...), 0o644)
	t.Setenv("CC_SERATO_SESSIONS", sess)
	sp, _ := seratoPlays()
	if sp["mph - raw.mp3"].P != 2 || sp["x - two.flac"].P != 1 {
		t.Fatalf("serato %v", sp)
	}

	// key detection: an A minor chord progression gives A minor (or its relative, C major); silence gives nothing
	const sr = 22050
	sig := make([]float64, sr*30)
	notes := [][]float64{{220, 261.63, 329.63}, {174.61, 220, 261.63}, {196, 246.94, 293.66}, {220, 261.63, 329.63}}
	for i := range sig {
		ch := notes[(i/(sr*2))%len(notes)]
		for _, f := range ch {
			sig[i] += 0.2 * math.Sin(2*math.Pi*f*float64(i)/sr)
		}
	}
	if k := keyFromSamples(sig, sr); k != "8A" && k != "8B" {
		t.Fatalf("key %q", k)
	}
	if k := keyFromSamples(make([]float64, sr*30), sr); k != "" {
		t.Fatalf("silence gave %q", k)
	}

	// stray files: a track Rekordbox has outside the DJ folder gets copied in on approval
	assets := filepath.Join(root, "A")
	os.MkdirAll(filepath.Join(assets, "UKG"), 0o755)
	cfg = Config{Assets: assets, Bad: filepath.Join(root, "B")}
	outside := filepath.Join(root, "Desktop", "Old - Gem.mp3")
	os.MkdirAll(filepath.Dir(outside), 0o755)
	gen(t, outside, "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink", "-b:a", "320k")
	rb := map[string]any{"id": "__rbexport", "tracks": map[string]any{"old - gem.mp3": []any{"", 0.0, 0.0, "Old", "Gem", filepath.ToSlash(outside), "UKG"}}}
	if st := strayFiles(rb, map[string]bool{}); len(st) != 1 {
		t.Fatalf("strays %v", st)
	}
	straySync = true
	items := []map[string]any{{"id": "__prefs", "prefs": map[string]any{"strayCopyAt": float64(10)}}}
	strayCopies(items, rb)
	_, e1 := os.Stat(filepath.Join(assets, "UKG", "Old - Gem.mp3"))
	_, e2 := os.Stat(filepath.Join(root, "B", "Imported BADQUALITY", "Old - Gem.mp3"))
	if e1 != nil && e2 != nil {
		t.Fatal("stray not copied")
	}
	if _, err := os.Stat(outside); err != nil {
		t.Fatal("original moved")
	}
	if st := strayFiles(rb, map[string]bool{"old - gem.mp3": true}); len(st) != 0 {
		t.Fatal("copied file still listed")
	}
}

func TestFreeDownloadResults(t *testing.T) {
	if !byExtension(todo{Type: "free_download"}) {
		t.Fatal("free downloads should go to the extension")
	}
	i := map[string]any{"best": map[string]any{"url": "https://hypeddit.com/x", "free": true}, "freeOk": true}
	resultPatch("free_download", false, "gate", "")(i)
	if n, _ := i["needsYou"].(map[string]any); n == nil || n["url"] != "https://hypeddit.com/x" {
		t.Fatalf("gate: %v", i)
	}
	j := map[string]any{"best": map[string]any{"url": "u", "free": true}, "freeOk": true}
	resultPatch("free_download", true, "", "")(j)
	if j["freeDownloadedAt"] == nil {
		t.Fatal("download not recorded")
	}
	items := []map[string]any{{"id": "a", "q": "A - B", "status": "get", "best": map[string]any{"url": "https://x.bandcamp.com/track/b", "free": true}, "freeOk": true, "freeDownloadedAt": j["freeDownloadedAt"]}}
	for _, td := range buildTodo(items) {
		if td.Type == "free_download" {
			t.Fatal("asked again right after downloading")
		}
	}
	k := map[string]any{"best": map[string]any{"url": "u", "free": true}, "freeOk": true}
	resultPatch("free_download", false, "not_free", "")(k)
	if k["freeOk"] != false || k["note"] == "" {
		t.Fatalf("not free: %v", k)
	}
}

func TestDJListsAndGatekeeper(t *testing.T) {
	root := t.TempDir()
	cfg.Assets = filepath.Join(root, "A")
	os.MkdirAll(filepath.Join(cfg.Assets, "_Clean Crate"), 0o755)
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	saveSnap("apple", []libSong{{T: "Faneto", A: "Chief Keef"}, {T: "Lofi Study", A: "Chill Guy"}, {T: "Warlord", A: "MPH"}}, libList{N: "UKG", U: "https://music.apple.com/library/playlist/p.1"})
	saveSnap("sc", []libSong{{T: "dunne - prima", A: "dunne", U: "https://soundcloud.com/dunne/prima"}})
	prefs := map[string]any{"id": "__prefs", "kind": "prefs", "prefs": map[string]any{"djLists": map[string]any{"picked": true, "apple": []any{"UKG"}, "scLikes": false}}}
	items := []map[string]any{prefs,
		{"id": "old", "q": "Chill Guy - Lofi Study", "from": "library check (Apple Music)", "status": "get"},
		{"id": "fk", "q": "Faneto - Chief Keef", "from": "soundcloud like", "save": map[string]any{"sc": "https://soundcloud.com/chiefkeef/faneto"}},
	}
	// the playlist read is due, then comes back with one song
	if td := djPlaylistTodos(items); len(td) != 1 || td[0].Type != "library_playlist" {
		t.Fatalf("playlist read todo: %+v", td)
	}
	saveSnap(plSnapName("UKG"), []libSong{{T: "Warlord", A: "MPH"}})
	p := map[string]map[string]any{}
	djListPatches(items, func(string) bool { return false }, p)
	if p["old"]["deleted"] != true {
		t.Fatalf("lofi from the whole-library check should leave the crate: %v", p)
	}
	made := 0
	for _, x := range p {
		if x["__create"] == true && x["q"] == "MPH - Warlord" && x["from"] == "apple music playlist" {
			made++
		}
	}
	if made != 1 {
		t.Fatalf("DJ playlist song should get a record: %v", p)
	}
	// gatekeeper: Faneto is in his Apple library, so no SoundCloud like or playlist
	for _, x := range buildTodo(items) {
		if x.ID == "fk" {
			t.Fatalf("gatekeeper let through %+v", x)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(cfg.Assets, "_Clean Crate", "cross-reference.txt")); len(b) != 0 {
		t.Log("cross-reference written early")
	}
	buildMirror(items)
	b, _ := os.ReadFile(filepath.Join(cfg.Assets, "_Clean Crate", "cross-reference.txt"))
	if !strings.Contains(string(b), "APPLE") || !strings.Contains(string(b), "Warlord") {
		t.Fatalf("cross-reference: %s", b)
	}
}

func TestApplePlays(t *testing.T) {
	root := t.TempDir()
	cfg.Downloads = root
	cfg.Assets = ""
	x := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple Computer//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Major Version</key><integer>1</integer><key>Application Version</key><string>1.0</string>
<key>Tracks</key><dict>
<key>1</key><dict><key>Track ID</key><integer>1</integer><key>Name</key><string>Warlord</string><key>Artist</key><string>MPH</string><key>Play Count</key><integer>42</integer></dict>
<key>2</key><dict><key>Track ID</key><integer>2</integer><key>Name</key><string>Tom &amp; Jerry</string><key>Artist</key><string>Efan</string></dict>
</dict></dict></plist>`
	os.WriteFile(filepath.Join(root, "Library.xml"), []byte(x), 0o644)
	m, _ := applePlays()
	if m[keyOf("MPH", "Warlord")] != 42 || len(m) != 1 {
		t.Fatalf("apple plays: %v", m)
	}
	p := map[string]map[string]any{}
	playsPatches([]map[string]any{{"id": "x", "q": "MPH - Warlord"}}, nil, p)
	if pl, _ := p["x"]["plays"].(map[string]any); pl["apple"] != 42 {
		t.Fatalf("plays patch: %v", p)
	}
}

func TestGatekeeperReversedTitle(t *testing.T) {
	root := t.TempDir()
	cfg.Assets = filepath.Join(root, "A")
	os.MkdirAll(filepath.Join(cfg.Assets, "_Clean Crate"), 0o755)
	dataDir = filepath.Join(root, "data")
	os.MkdirAll(dataDir, 0o755)
	saveSnap("apple", []libSong{{T: "Faneto", A: "Chief Keef"}})
	items := []map[string]any{{"id": "fk", "q": "Faneto - Chief Keef", "artist": "Faneto", "title": "Chief Keef", "from": "soundcloud like", "genre": "Rap", "soundcloud": "https://soundcloud.com/chiefkeef/faneto-chief-keef"}}
	for _, x := range buildTodo(items) {
		if x.ID == "fk" {
			t.Fatalf("reversed title got through: %+v", x)
		}
	}
}

func TestGenreRules(t *testing.T) {
	cfg = Config{Assets: t.TempDir()}
	items := []map[string]any{
		{"id": "__rbexport", "kind": "rbexport", "v": 2.0, "tracks": map[string]any{
			"a.mp3": []any{"", 138.0, 1.0, "Efan", "Tune A", "C:/M/Rekordbox Assets/UKG/a.mp3", "Electronic"},
			"b.mp3": []any{"", 140.0, 1.0, "Efan", "Tune B", "C:/M/Rekordbox Assets/UKG/b.mp3", "Electronic"},
			"c.mp3": []any{"", 174.0, 1.0, "DON DARKOE", "Bassline Junkie (DON DARKOE banned remix)", "C:/M/Rekordbox Assets/Fast Dance/c.mp3", "Electronic"},
		}},
	}
	g := newGenreCtx(items)
	if p := g.playlistFor(map[string]any{"q": "Efan - Wrapup", "genre": "Electronic"}); p != "Clean Crate · UKG" {
		t.Fatalf("artist rule: %q", p)
	}
	if p := g.playlistFor(map[string]any{"q": "DON DARKOE - Bassline Junkie (DON DARKOE banned remix)"}); p != "Clean Crate · DnB" {
		t.Fatalf("bpm should beat the word bassline: %q", p)
	}
	if p := g.playlistFor(map[string]any{"q": "X - Y", "libraryFile": "House/x.mp3", "genre": "uk garage"}); p != "Clean Crate · House" {
		t.Fatalf("his folder first: %q", p)
	}
	if p := g.playlistFor(map[string]any{"q": "50 Cent - Many Men", "bpm": 170.0, "genre": "Hip-Hop/Rap"}); p != "Clean Crate · Rap" {
		t.Fatalf("rap label beats double-time BPM: %q", p)
	}
}

func TestStrongCluesOnlyForMoves(t *testing.T) {
	cfg = Config{Assets: t.TempDir()}
	items := []map[string]any{{"id": "__rbexport", "kind": "rbexport", "v": 2.0, "tracks": map[string]any{
		"a.mp3": []any{"", 138.0, 1.0, "Travis Scott", "Remix A", "C:/M/Rekordbox Assets/UKG/a.mp3", ""},
		"b.mp3": []any{"", 138.0, 1.0, "Travis Scott", "Remix B", "C:/M/Rekordbox Assets/UKG/b.mp3", ""},
	}}}
	g := newGenreCtx(items)
	backyard := map[string]any{"q": "Travis Scott - Backyard"}
	if g.playlistFor(backyard) != "Clean Crate · UKG" || g.strongFor(backyard) != "" {
		t.Fatal("artist rule is a weak clue: decides new songs, never a move")
	}
	if g.strongFor(map[string]any{"q": "X - Y", "libraryFile": "DnB/x.mp3"}) != "Clean Crate · DnB" {
		t.Fatal("his folder is a strong clue")
	}
}

func TestGenreLearnsFromCorrections(t *testing.T) {
	g := &genreCtx{byKey: map[string]rbInfo{}, artist: map[string]map[string]int{}, djFolder: map[string]string{}, override: map[string]string{normText("Doja Cat - Juicy"): "Jungle"}}
	g.learn(map[string]string{"Doja Cat - Juicy": "Jungle"})
	if p := g.playlistFor(map[string]any{"q": "Doja Cat - Juicy"}); p != "Clean Crate · Jungle" {
		t.Fatalf("override: %s", p)
	}
	if p := g.playlistFor(map[string]any{"q": "Doja Cat - Other Song"}); p != "Clean Crate · Jungle" {
		t.Fatalf("learned from correction: %s", p)
	}
	// half-time reading of a jungle tempo
	g2 := &genreCtx{byKey: map[string]rbInfo{}, artist: map[string]map[string]int{}, override: map[string]string{}}
	if p := g2.playlistFor(map[string]any{"q": "X - Y", "bpm": 86.0, "genre": "Bass House"}); p != "Clean Crate · DnB" {
		t.Fatalf("half time: %s", p)
	}
}
