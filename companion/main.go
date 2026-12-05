// Clean Crate Companion: a free background helper for the computer that holds the music library.
//
// Every minute it looks in Downloads for new audio files (and zips) that are crate tracks —
// Beatport/Bandcamp purchases and free downloads — checks their quality, converts WAV/AIFF to
// FLAC, files them by genre into Rekordbox Assets, sends the low-quality copy they replace to
// the Recycle Bin, marks the track as in the library in the crate, and queues it for Rekordbox.
// Files that aren't crate tracks are never touched. It also writes _Clean Crate/companion-status.json
// so the laptop jobs can tell quickly whether there's anything to do.
package main

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const version = "companion-1.68"

type Config struct {
	SyncURL   string `json:"syncUrl"`
	Assets    string `json:"assets"`
	Bad       string `json:"bad"`
	Downloads string `json:"downloads"`
	Since     int64  `json:"since"` // only files downloaded after this (unix ms) are considered
	DryRun    bool   `json:"dryRun,omitempty"`
}

type State struct {
	Seen map[string]string `json:"seen"` // "path|size|mtime" -> outcome
}

var (
	cfg      Config
	st       State
	dataDir  string
	mu       sync.Mutex
	status   = map[string]any{}
	lastStat string
	lastWrit time.Time
	recent   []map[string]any
)

func main() {
	dataDir = appDataDir()
	os.MkdirAll(dataDir, 0o755)
	if installIfNeeded() {
		return
	}
	lf, _ := os.OpenFile(filepath.Join(dataDir, "companion.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if lf != nil {
		if fi, _ := lf.Stat(); fi != nil && fi.Size() > 2<<20 {
			lf.Truncate(0)
		}
		log.SetOutput(lf)
	}
	if err := loadJSON(filepath.Join(dataDir, "config.json"), &cfg); err != nil || cfg.SyncURL == "" {
		log.Println("not paired yet:", err) // the setup page below takes care of it
	}
	loadJSON(filepath.Join(dataDir, "state.json"), &st)
	if st.Seen == nil {
		st.Seen = map[string]string{}
	}
	// single instance + tiny status page at http://127.0.0.1:47823
	ln, err := net.Listen("tcp", "127.0.0.1:47823")
	if err != nil {
		log.Println("already running")
		return
	}
	go http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if setupHandler(w, r) {
			return
		}
		if extensionHandler(w, r) {
			return
		}
		if r.URL.Path == "/quit" && r.Header.Get("X-Clean-Crate") == "quit" { // a newer copy installing itself
			w.Write([]byte("bye"))
			go func() { time.Sleep(300 * time.Millisecond); os.Exit(0) }()
			return
		}
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(status)
	}))
	if cfg.SyncURL == "" {
		openBrowser("http://127.0.0.1:47823/setup")
		<-setupDone
		log.Println("paired")
	}
	log.Println("started", version)
	go signalLoop()
	go calibrateRhythm()
	once := len(os.Args) > 1 && os.Args[1] == "--once"
	lastCrate := time.Time{}
	for {
		checkUpdate()
		resolveAppleQueue(15)
		if scanDue() {
			startWeeklyScan()
		}
		force := time.Since(lastCrate) > 3*time.Minute
		if tick(force) || force {
			lastCrate = time.Now()
		}
		if once {
			return
		}
		select { // every minute, or sooner when a read starts, moves or ends (the app shows it right away)
		case <-tickWake:
			time.Sleep(2 * time.Second)
		case <-time.After(60 * time.Second):
		}
	}
}

var tickWake = make(chan struct{}, 1)

func nudgeTick() {
	select {
	case tickWake <- struct{}{}:
	default:
	}
}

/* ------------------------------------------------------------------ crate */

func getCrate() (map[string]any, []map[string]any, error) {
	c := &http.Client{Timeout: 40 * time.Second}
	r, err := c.Get(cfg.SyncURL)
	if err != nil {
		return nil, nil, err
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return nil, nil, fmt.Errorf("crate %d", r.StatusCode)
	}
	crateBase = r.Header.Get("X-Clean-Crate-Saved")
	var doc map[string]any
	if err := json.NewDecoder(r.Body).Decode(&doc); err != nil {
		return nil, nil, err
	}
	raw, _ := doc["items"].([]any)
	items := make([]map[string]any, 0, len(raw))
	for _, x := range raw {
		if m, ok := x.(map[string]any); ok {
			items = append(items, m)
		}
	}
	return doc, items, nil
}

// saveCrate: GET fresh, apply patches to those ids only, PUT the whole crate back.
// saveCrateFn: GET fresh, run each change function on its record, PUT back; returns the fresh items.
func saveCrateFn(fns map[string]func(map[string]any)) ([]map[string]any, error) {
	var items []map[string]any
	var err error
	for try := 0; try < 3; try++ {
		if items, err = saveCrateFnOnce(fns); err != errCrateChanged {
			return items, err
		}
	}
	return items, err
}

func saveCrateFnOnce(fns map[string]func(map[string]any)) ([]map[string]any, error) {
	crateMu.Lock()
	defer crateMu.Unlock()
	doc, items, err := getCrate()
	if err != nil {
		return nil, err
	}
	now := float64(time.Now().UnixMilli())
	for _, i := range items {
		if f, ok := fns[str(i["id"])]; ok {
			f(i)
			i["updatedAt"] = now
		}
	}
	if cfg.DryRun {
		return items, nil
	}
	if err := putCrate(doc); err != nil {
		return nil, err
	}
	return items, nil
}

// crateBase: which save the last fetch saw. Sent with every save so the helper can store it without
// re-merging (Dec 4); if someone saved in between, the helper answers 409 and the caller fetches again.
var crateBase string

var errCrateChanged = errors.New("crate changed since it was fetched")

// slimRemoved: removed songs keep only what's needed to know they were removed (Dec 4: 675 removed
// songs carried 840 KB of store lookups and pushed the crate over 2 MB).
func slimRemoved(doc map[string]any) {
	raw, _ := doc["items"].([]any)
	for _, x := range raw {
		i, ok := x.(map[string]any)
		if !ok || i["deleted"] != true || str(i["kind"]) != "" || strings.HasPrefix(str(i["id"]), "__") {
			continue
		}
		slim := false
		for _, k := range []string{"sources", "best", "cover", "lead", "have", "candidates", "tags", "unofficialFree"} {
			if _, ok := i[k]; ok {
				delete(i, k)
				slim = true
			}
		}
		if slim { // newer stamp so open copies of the app take the slim version instead of sending theirs back
			i["updatedAt"] = float64(time.Now().UnixMilli())
		}
	}
}

func putCrate(doc map[string]any) error {
	slimRemoved(doc)
	body, _ := json.Marshal(doc)
	req, _ := http.NewRequest("PUT", cfg.SyncURL, bytes.NewReader(body))
	req.Header.Set("content-type", "application/json")
	if crateBase != "" {
		req.Header.Set("X-Clean-Crate-Base", crateBase)
	}
	r, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode == http.StatusConflict {
		return errCrateChanged
	}
	if r.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(r.Body, 300))
		return fmt.Errorf("crate save %d (%d bytes): %s", r.StatusCode, len(body), strings.TrimSpace(string(msg)))
	}
	if v := r.Header.Get("X-Clean-Crate-Saved"); v != "" {
		crateBase = v
	}
	return nil
}

func saveCrate(patches map[string]map[string]any) error {
	var err error
	for try := 0; try < 3; try++ { // someone saved in between: fetch again and re-apply
		if err = saveCrateOnce(patches); err != errCrateChanged {
			return err
		}
	}
	return err
}

func saveCrateOnce(patches map[string]map[string]any) error {
	if len(patches) == 0 || cfg.DryRun {
		return nil
	}
	crateMu.Lock()
	defer crateMu.Unlock()
	doc, items, err := getCrate()
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	seen := map[string]bool{}
	for _, i := range items {
		seen[str(i["id"])] = true
	}
	for id, p := range patches {
		if p["__create"] == true && !seen[id] {
			n := map[string]any{"id": id, "added": now}
			items = append(items, n)
			raw, _ := doc["items"].([]any)
			doc["items"] = append(raw, n)
		}
	}
	for _, i := range items {
		p, ok := patches[str(i["id"])]
		if !ok {
			continue
		}
		for k, v := range p {
			if k == "__create" {
				continue
			}
			if k == "cart.status" {
				if c, ok := i["cart"].(map[string]any); ok {
					c["status"] = v
					c["doneAt"] = now
				}
				continue
			}
			i[k] = v
		}
		i["updatedAt"] = now
	}
	body, _ := json.Marshal(doc)
	req, _ := http.NewRequest("PUT", cfg.SyncURL, bytes.NewReader(body))
	req.Header.Set("content-type", "application/json")
	r, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(r.Body, 300))
		return fmt.Errorf("crate save %d (%d bytes): %s", r.StatusCode, len(body), strings.TrimSpace(string(msg)))
	}
	return nil
}

/* ------------------------------------------------------------------ the loop */

type cand struct{ path, key, zip string }

var skipDirs = regexp.MustCompile(`(?i)^(clean crate (filed|other|low quality)|_cc_unzip)$`)
var partial = regexp.MustCompile(`(?i)\.(crdownload|part|tmp|download)$`)

func newFiles() []cand {
	var out []cand
	ents, err := os.ReadDir(cfg.Downloads)
	if err != nil {
		log.Println("downloads:", err)
		return nil
	}
	for _, e := range ents {
		if e.IsDir() || partial.MatchString(e.Name()) {
			continue
		}
		name := e.Name()
		isZip := strings.EqualFold(filepath.Ext(name), ".zip")
		if !audioExt.MatchString(name) && !isZip {
			continue
		}
		fi, err := e.Info()
		if err != nil || fi.ModTime().UnixMilli() < cfg.Since || time.Since(fi.ModTime()) < 30*time.Second {
			continue // older than the companion, or still downloading
		}
		p := filepath.Join(cfg.Downloads, name)
		key := fmt.Sprintf("%s|%d|%d", p, fi.Size(), fi.ModTime().Unix())
		if _, done := st.Seen[key]; done {
			continue
		}
		out = append(out, cand{path: p, key: key})
	}
	return out
}

func unzipAudio(zp string) ([]string, error) {
	zr, err := zip.OpenReader(zp)
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	dir := filepath.Join(cfg.Downloads, "_cc_unzip", safeName(strings.TrimSuffix(filepath.Base(zp), filepath.Ext(zp))))
	os.MkdirAll(dir, 0o755)
	var out []string
	for _, f := range zr.File {
		base := filepath.Base(f.Name)
		if f.FileInfo().IsDir() || strings.HasPrefix(base, "._") || !audioExt.MatchString(base) {
			continue
		}
		dst := filepath.Join(dir, safeName(base))
		rc, err := f.Open()
		if err != nil {
			continue
		}
		w, err := os.Create(dst)
		if err == nil {
			io.Copy(w, rc)
			w.Close()
			out = append(out, dst)
		}
		rc.Close()
	}
	return out, nil
}

// tick returns true when it fetched the crate.
func tick(force bool) bool {
	files := newFiles()
	if len(files) == 0 && !force {
		return false
	}
	_, items, err := getCrate()
	if err != nil {
		log.Println("crate:", err)
		setStatus(nil, err.Error())
		return false
	}
	patches := map[string]map[string]any{}
	var queue []string
	var logRows [][]string
	for _, c := range files {
		paths := []string{c.path}
		if strings.EqualFold(filepath.Ext(c.path), ".zip") {
			paths, _ = unzipAudio(c.path)
		}
		filedAny := false
		for _, f := range paths {
			res := handle(f, items, patches, &queue, &logRows)
			if res == "filed" {
				filedAny = true
			}
			if c.path == f {
				st.Seen[c.key] = res
			}
		}
		if c.path != "" && strings.EqualFold(filepath.Ext(c.path), ".zip") {
			st.Seen[c.key] = map[bool]string{true: "zip filed", false: "zip: no crate tracks"}[filedAny]
			if filedAny && !cfg.DryRun {
				moveInto(c.path, filepath.Join(cfg.Downloads, "Clean Crate filed"))
			}
		}
	}
	cc := filepath.Join(cfg.Assets, "_Clean Crate")
	if len(queue) > 0 && !cfg.DryRun {
		appendText(filepath.Join(cc, "rekordbox-queue.jsonl"), strings.Join(queue, "\n")+"\n")
	}
	sendSets := setsPending(items)
	setsPatch(items, patches)
	rekordboxSync(items, len(queue) > 0 || sendSets)
	mirrorPatches(items, patches)
	libraryPatch(items, patches, len(queue) > 0)
	rb := currentRB(items, patches)
	streamingPatch(items, rb, patches)
	playsPatches(items, rb, patches)
	strayCopies(items, rb)
	if p := noticesPatch(items); p != nil {
		patches["__notices"] = p
	}
	if err := saveCrate(patches); err != nil {
		log.Println("crate save:", err)
		setStatus(nil, "couldn't save to the cloud: "+err.Error()) // shows instead of failing silently
	}
	askHelperLookups(items)
	if len(logRows) > 0 && !cfg.DryRun {
		var b bytes.Buffer
		w := csv.NewWriter(&b)
		w.WriteAll(logRows)
		appendText(filepath.Join(cc, "download-log.csv"), b.String())
	}
	saveJSON(filepath.Join(dataDir, "state.json"), st)
	// re-read so counts reflect what was just filed
	if len(patches) > 0 {
		if _, fresh, err := getCrate(); err == nil {
			items = fresh
		}
	}
	setStatus(items, "")
	return true
}

// handle one audio file; returns the outcome.
func handle(f string, items []map[string]any, patches map[string]map[string]any, queue *[]string, logRows *[][]string) string {
	p, err := probe(f)
	if err != nil {
		return "not audio"
	}
	item := bestMatch(items, p, f)
	if item == nil {
		return "not a crate track"
	}
	id := str(item["id"])
	artist, title := itemArtist(item), itemTitle(item)
	day := time.Now().Format("2006-01-02")
	g, _, err := gradeFile(f)
	if err != nil {
		return "unreadable"
	}
	row := func(file, result string) {
		*logRows = append(*logRows, []string{day, artist, title, "id=" + id, file, g.Grade, result})
	}
	low, mode := g.Grade == "low", lowMode(items)
	if low && mode == "downloads" {
		if !cfg.DryRun {
			moveInto(f, filepath.Join(cfg.Downloads, "Clean Crate low quality"))
		}
		patches[id] = map[string]any{"lastDownload": map[string]any{"at": time.Now().UnixMilli(), "grade": "low", "codec": g.Codec, "kbps": g.Kbps}}
		row(filepath.Base(f), "low quality download (companion) — kept the track to buy")
		addRecent(artist+" - "+title, "low quality, not filed")
		return "low"
	}
	// convert WAV/AIFF to FLAC (lossless, about half the size)
	final := f
	if regexp.MustCompile(`(?i)\.(wav|aiff?)$`).MatchString(f) {
		out := filepath.Join(dataDir, "work", safeName(strings.TrimSuffix(filepath.Base(f), filepath.Ext(f)))+".flac")
		os.MkdirAll(filepath.Dir(out), 0o755)
		if _, err := run(ffmpegBin(), "-v", "error", "-y", "-i", f, "-map_metadata", "0", "-c:a", "flac", "-compression_level", "8", out); err == nil {
			final = out
		}
	}
	exists := func(rel string) bool {
		fi, err := os.Stat(filepath.Join(cfg.Assets, filepath.FromSlash(rel)))
		return err == nil && fi.IsDir()
	}
	folder := folderFor(item, final, exists)
	// low quality: its own folder (default), never the main DJ folder, unless the user allows it
	root, prefix := cfg.Assets, ""
	if low && mode == "separate" {
		root, prefix = lowRoot(), "BADQUALITY/"
		if fi, err := os.Stat(filepath.Join(root, filepath.FromSlash(folder)+" BADQUALITY")); err == nil && fi.IsDir() {
			folder += " BADQUALITY"
		}
	}
	name := safeName(strings.TrimSpace(map[bool]string{true: artist + " - ", false: ""}[artist != ""]+title)) + strings.ToLower(filepath.Ext(final))
	rel := folder + "/" + name
	dst := filepath.Join(root, filepath.FromSlash(rel))
	if !cfg.DryRun {
		os.MkdirAll(filepath.Dir(dst), 0o755)
		if _, err := os.Stat(dst); err == nil {
			rel = folder + "/" + strings.TrimSuffix(name, filepath.Ext(name)) + " (new)" + filepath.Ext(name)
			dst = filepath.Join(root, filepath.FromSlash(rel))
		}
		if err := copyFile(final, dst); err != nil {
			log.Println("copy:", err)
			return "copy failed"
		}
		if final != f {
			os.Remove(final)
		}
	}
	// the low-quality copy it replaces goes to the Recycle Bin (only after the new copy is filed)
	rel = prefix + rel
	replaced := ""
	if lc := lowCopyRel(item); lc != "" && !low {
		low := lc
		if lp, lrel := resolveLow(low, item); lp != "" && !samePath(lp, dst) {
			replaced = lrel
			if !cfg.DryRun {
				if err := recycle(lp); err != nil {
					log.Println("recycle:", err)
					replaced = ""
				} else {
					appendText(filepath.Join(cfg.Assets, "_Clean Crate", "dupes-removed.csv"),
						csvLine([]string{day, lrel, rel}))
				}
			}
		}
	}
	if !cfg.DryRun {
		moveInto(f, filepath.Join(cfg.Downloads, "Clean Crate filed"))
	}
	patch := map[string]any{"status": "got", "libraryFile": rel, "libraryGrade": g.Grade,
		"companion": map[string]any{"at": time.Now().UnixMilli(), "result": "filed", "file": rel}}
	if low {
		// still wanted: stays in To get as an upgrade
		delete(patch, "status")
		patch["from"], patch["file"] = "upgrade", rel
		patch["lastDownload"] = map[string]any{"at": time.Now().UnixMilli(), "grade": "low", "codec": g.Codec, "kbps": g.Kbps}
	}
	if c, ok := item["cart"].(map[string]any); ok && str(c["status"]) != "" {
		patch["cart.status"] = "done"
	}
	patches[id] = patch
	q, _ := json.Marshal(map[string]any{"at": time.Now().UTC().Format(time.RFC3339), "import": rel, "low": low,
		"replaced": nilIfEmpty(replaced), "track": str(item["q"])})
	*queue = append(*queue, string(q))
	row(rel, "filed by companion"+map[bool]string{true: "; replaced " + replaced, false: ""}[replaced != ""])
	addRecent(artist+" - "+title, "filed in "+map[bool]string{true: "low-quality folder ", false: ""}[prefix != ""]+folder+" ("+g.Label+")")
	log.Println("filed", rel, g.Grade, "replaced:", replaced)
	return "filed"
}

// resolveLow finds the actual low-quality file on disk. Paths starting "BADQUALITY/" live in the BADQUALITY folder.
func resolveLow(low string, item map[string]any) (string, string) {
	low = filepath.ToSlash(low)
	root, rel := cfg.Assets, low
	if strings.HasPrefix(low, "BADQUALITY/") {
		root, rel = lowRoot(), strings.TrimPrefix(low, "BADQUALITY/")
	}
	if root == "" {
		return "", ""
	}
	full := filepath.Join(root, filepath.FromSlash(rel))
	if audioExt.MatchString(rel) {
		if fi, err := os.Stat(full); err == nil && !fi.IsDir() {
			return full, low
		}
		return "", ""
	}
	// only the folder is known: the one file whose name has every title word
	tw := words(itemTitle(item), stopTitle)
	ents, err := os.ReadDir(full)
	if err != nil || len(tw) == 0 {
		return "", ""
	}
	var hit []string
	for _, e := range ents {
		if !e.IsDir() && audioExt.MatchString(e.Name()) && hasAll(normText(e.Name()), tw) {
			hit = append(hit, e.Name())
		}
	}
	if len(hit) != 1 {
		return "", ""
	}
	return filepath.Join(full, hit[0]), strings.TrimSuffix(low, "/") + "/" + hit[0]
}

/* ------------------------------------------------------------------ status for the laptop jobs */

func setStatus(items []map[string]any, errText string) {
	mu.Lock()
	defer mu.Unlock()
	status["version"] = version
	status["lastSeen"] = time.Now().Format(time.RFC3339)
	status["error"] = errText
	status["recent"] = recent
	if items != nil {
		var cartQueued, cartOpen, freeForLaptop, savesPending int
		week := int64(7 * 24 * time.Hour / time.Millisecond)
		now := time.Now().UnixMilli()
		for _, i := range items {
			del, _ := i["deleted"].(bool)
			if c, ok := i["cart"].(map[string]any); ok && !del {
				switch str(c["status"]) {
				case "queued":
					cartQueued++
				case "added", "paid":
					cartOpen++
				}
			}
			if b, ok := i["best"].(map[string]any); ok && !del && str(i["status"]) != "got" {
				cloud, _ := i["cloud"].(map[string]any)
				if b["free"] == true && i["freeOk"] == true && i["needsYou"] == nil && str(i["note"]) == "" && str(cloud["result"]) != "filed" {
					freeForLaptop++
				}
			}
			if str(i["kind"]) == "libmove" && str(i["status"]) == "approved" {
				savesPending++
				continue
			}
			if del && i["cleanedAt"] == nil {
				continue
			}
			save, _ := i["save"].(map[string]any)
			saved, _ := i["saved"].(map[string]any)
			pend := false
			if str(i["pushTo"]) != "" && i["pushedAt"] == nil {
				recheck := strings.Contains(str(i["pushResult"]), "recheck") && now-int64(num(i["updatedAt"])) < week
				pend = !recheck
			}
			if save != nil && str(save["apple"]) != "" && (saved == nil || saved["apple"] == nil) {
				pend = true
			}
			if save != nil && str(save["sc"]) != "" && str(save["apple"]) == "" && (saved == nil || saved["sc"] == nil) {
				pend = true
			}
			if str(i["kind"]) == "libmove" && str(i["status"]) == "approved" {
				savesPending++
				continue
			}
			if i["unlike"] == true { // a Clean Crate SoundCloud like to undo: the track is in Apple Music
				pend = true
			}
			if pend {
				savesPending++
			}
		}
		status["cartQueued"] = cartQueued
		status["cartAddedOrPaid"] = cartOpen
		status["freeForLaptop"] = freeForLaptop
		status["savesPending"] = savesPending
		status["rekordboxPending"] = rekordboxPending()
		currentItems = items
		status["todo"] = writeTodo(items)
		status["extensionActive"] = extensionActive()
	}
	// write the file when something changed, or every 30 minutes as a heartbeat
	cp := map[string]any{}
	for k, v := range status {
		if k != "lastSeen" {
			cp[k] = v
		}
	}
	sig, _ := json.Marshal(cp)
	if string(sig) != lastStat || time.Since(lastWrit) > 30*time.Minute {
		if !cfg.DryRun {
			saveJSON(filepath.Join(cfg.Assets, "_Clean Crate", "companion-status.json"), status)
		}
		lastStat, lastWrit = string(sig), time.Now()
	}
}

func rekordboxPending() int {
	cc := filepath.Join(cfg.Assets, "_Clean Crate")
	done := map[string]bool{}
	if b, err := os.ReadFile(filepath.Join(cc, "rekordbox-done.txt")); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			done[strings.TrimSpace(l)] = true
		}
	}
	b, err := os.ReadFile(filepath.Join(cc, "rekordbox-queue.jsonl"))
	if err != nil {
		return 0
	}
	n := 0
	for _, l := range strings.Split(string(b), "\n") {
		var q map[string]any
		if json.Unmarshal([]byte(l), &q) != nil {
			continue
		}
		imp := str(q["import"])
		if imp == "" || done[imp] {
			continue
		}
		if _, err := os.Stat(filepath.Join(cfg.Assets, filepath.FromSlash(imp))); err == nil {
			n++
		}
	}
	return n
}

func addRecent(track, what string) {
	mu.Lock()
	defer mu.Unlock()
	recent = append([]map[string]any{{"at": time.Now().Format(time.RFC3339), "track": track, "result": what}}, recent...)
	if len(recent) > 15 {
		recent = recent[:15]
	}
}

/* ------------------------------------------------------------------ helpers */

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".cc-part"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

func moveInto(f, dir string) {
	os.MkdirAll(dir, 0o755)
	dst := filepath.Join(dir, filepath.Base(f))
	if _, err := os.Stat(dst); err == nil {
		dst = filepath.Join(dir, fmt.Sprintf("%d %s", time.Now().Unix(), filepath.Base(f)))
	}
	if err := os.Rename(f, dst); err != nil {
		if copyFile(f, dst) == nil {
			os.Remove(f)
		}
	}
}

func appendText(path, text string) {
	os.MkdirAll(filepath.Dir(path), 0o755)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		log.Println("append:", err)
		return
	}
	defer f.Close()
	f.WriteString(text)
}

func csvLine(cols []string) string {
	var b bytes.Buffer
	w := csv.NewWriter(&b)
	w.Write(cols)
	w.Flush()
	return b.String()
}

func loadJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), v)
}
func saveJSON(path string, v any) {
	b, _ := json.MarshalIndent(v, "", "  ")
	tmp := path + ".tmp"
	if os.WriteFile(tmp, b, 0o644) == nil {
		os.Rename(tmp, path)
	}
}

func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }
func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func num(v any) float64 { f, _ := v.(float64); return f }

var syncKeyRe = regexp.MustCompile(`(?:sync-|key=)([A-Za-z0-9_-]{24,64})`)

// pairFrom reads the sync key out of pair.txt (a Clean Crate sync link).
func pairFrom(dir string) (string, error) {
	b, err := os.ReadFile(filepath.Join(dir, "pair.txt"))
	if err != nil {
		return "", err
	}
	m := syncKeyRe.FindSubmatch(b)
	if m == nil {
		return "", errors.New("pair.txt has no Clean Crate sync link")
	}
	return "https://clean-crate-lookup.tadeusz-c41.workers.dev/sync?key=" + string(m[1]), nil
}

func sortedKeys(m map[string]string) []string {
	k := make([]string, 0, len(m))
	for x := range m {
		k = append(k, x)
	}
	sort.Strings(k)
	return k
}

var urlRe = regexp.MustCompile(`https?://\S+`)

// noticesPatch mirrors _Clean Crate/needs-you.md (written by the laptop jobs) into the crate record
// "__notices", so the app's "Needs you" bell shows them on every device. Nil when unchanged.
func noticesPatch(items []map[string]any) map[string]any {
	b, _ := os.ReadFile(filepath.Join(cfg.Assets, "_Clean Crate", "needs-you.md"))
	list := []any{}
	head := ""
	for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		t := strings.TrimSpace(l)
		switch {
		case strings.HasPrefix(t, "## "):
			head = strings.TrimSpace(strings.TrimPrefix(t, "## "))
		case strings.HasPrefix(t, "- ") || strings.HasPrefix(t, "* "):
			txt := strings.TrimSpace(t[2:])
			if txt == "" || strings.HasPrefix(strings.ToLower(txt), "nothing right now") {
				continue
			}
			if head != "" {
				txt = head + " — " + txt
			}
			n := map[string]any{"text": txt}
			if u := urlRe.FindString(txt); u != "" {
				n["url"] = strings.TrimRight(u, ").,")
			}
			list = append(list, n)
		}
	}
	for _, n := range extraNotices {
		list = append(list, n)
	}
	for _, n := range giveUpNotices() {
		list = append(list, n)
	}
	var cur any
	for _, i := range items {
		if str(i["id"]) == "__notices" {
			cur = i["list"]
		}
	}
	a, _ := json.Marshal(cur)
	c, _ := json.Marshal(list)
	if string(a) == string(c) || (cur == nil && len(list) == 0) {
		return nil
	}
	return map[string]any{"__create": true, "kind": "notices", "deleted": true, "q": "(needs you notes)", "list": list}
}

// lowRoot: where low-quality files live (the configured BADQUALITY folder, else "<DJ folder> Low quality").
func lowRoot() string {
	if cfg.Bad != "" {
		return cfg.Bad
	}
	if cfg.Assets == "" {
		return ""
	}
	return cfg.Assets + " Low quality"
}

// prefStr reads a Clean Crate setting saved by the app.
func prefStr(items []map[string]any, key, def string) string {
	for _, i := range items {
		if str(i["id"]) == "__prefs" {
			if p, ok := i["prefs"].(map[string]any); ok {
				if v := str(p[key]); v != "" {
					return v
				}
			}
		}
	}
	return def
}

// lowMode: what happens to low-quality downloads — "separate" (default), "main" or "downloads".
func lowMode(items []map[string]any) string {
	switch m := prefStr(items, "lowQuality", "separate"); m {
	case "main", "downloads":
		return m
	}
	return "separate"
}

var lastHelperLookup time.Time

// askHelperLookups: crate songs waiting to be priced (found "queued") are looked up by the helper with the
// page's own rules; this just nudges it once a minute while there are some (Dec 3, 2026).
func askHelperLookups(items []map[string]any) {
	if cfg.DryRun || cfg.SyncURL == "" || time.Since(lastHelperLookup) < 55*time.Second {
		return
	}
	n := 0
	for _, i := range items {
		if b, _ := i["deleted"].(bool); !b && str(i["found"]) == "queued" {
			n++
		}
	}
	if n == 0 || !strings.Contains(cfg.SyncURL, "/sync?") {
		return
	}
	lastHelperLookup = time.Now()
	u := strings.Replace(cfg.SyncURL, "/sync?", "/crate/lookup?", 1) + "&n=3"
	go func() {
		r, err := (&http.Client{Timeout: 90 * time.Second}).Post(u, "application/json", nil)
		if err != nil {
			log.Println("helper lookups:", err)
			return
		}
		r.Body.Close()
	}()
}
