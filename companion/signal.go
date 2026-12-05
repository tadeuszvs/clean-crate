package main

// Reads start in seconds (Dec 4). Every few seconds the companion asks the helper only "when did he last
// tap Read my libraries now?" (a few bytes). A new tap counts at once: the reads go to the top of the
// to-do list, and an extension waiting on /wait hears about it immediately.

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
)

var (
	sigMu      sync.Mutex
	sigReadNow time.Time
	sigStop    time.Time
	sigWake    = make(chan struct{})
)

func signalLoop() {
	if cfg.SyncURL == "" {
		return
	}
	u := strings.Replace(cfg.SyncURL, "/sync?", "/signal?", 1)
	cl := &http.Client{Timeout: 8 * time.Second}
	for {
		if resp, err := cl.Get(u); err == nil {
			var v struct {
				ReadNowAt  float64 `json:"readNowAt"`
				ReadStopAt float64 `json:"readStopAt"`
			}
			json.NewDecoder(resp.Body).Decode(&v)
			resp.Body.Close()
			if v.ReadStopAt > 0 {
				sigMu.Lock()
				if t := time.UnixMilli(int64(v.ReadStopAt)); t.After(sigStop) {
					sigStop = t
				}
				sigMu.Unlock()
			}
			if v.ReadNowAt > 0 {
				t := time.UnixMilli(int64(v.ReadNowAt))
				sigMu.Lock()
				isNew := t.After(sigReadNow) && time.Since(t) < 2*time.Hour
				if t.After(sigReadNow) {
					sigReadNow = t
				}
				if isNew {
					close(sigWake) // wake every waiting extension request
					nudgeTick()
					sigWake = make(chan struct{})
				}
				sigMu.Unlock()
			}
		}
		postStatus(cl, u)
		time.Sleep(3 * time.Second)
	}
}

// postStatus (Dec 5): a small note for the app (is a read queued, running, done; when each library was last
// read), sent only when it changes (and every 30 s while a read is pending), so the button is never stale.
var (
	lastLive     string
	lastLiveSent time.Time
)

func liveStatus() map[string]any {
	mu.Lock()
	items := currentItems
	mu.Unlock()
	ms := func(t time.Time) int64 {
		if t.IsZero() {
			return 0
		}
		return t.UnixMilli()
	}
	out := map[string]any{"apple": ms(snapTime("apple")), "sc": ms(snapTime("sc")), "done": ms(readDoneAt(items)), "last": ms(readLastAt(items))}
	if rr := readReport(items); rr != nil {
		out["reading"] = rr
		out["tap"] = ms(readNowAt(items))
	}
	return out
}

func postStatus(cl *http.Client, u string) {
	st := liveStatus()
	b, _ := json.Marshal(st)
	_, pending := st["reading"]
	if string(b) == lastLive && (!pending || time.Since(lastLiveSent) < 30*time.Second) {
		return
	}
	st["at"] = time.Now().UnixMilli()
	full, _ := json.Marshal(st)
	resp, err := cl.Post(u, "application/json", strings.NewReader(string(full)))
	if err != nil {
		return
	}
	resp.Body.Close()
	if resp.StatusCode == 200 {
		lastLive, lastLiveSent = string(b), time.Now()
	}
}

func signalTime() time.Time {
	sigMu.Lock()
	defer sigMu.Unlock()
	return sigReadNow
}

// waitForWork: the extension's /wait request returns as soon as he taps Read now (or after 25 s).
func waitForWork(w http.ResponseWriter, r *http.Request) {
	sigMu.Lock()
	ch := sigWake
	sigMu.Unlock()
	select {
	case <-ch:
		json.NewEncoder(w).Encode(map[string]any{"work": true})
	case <-time.After(25 * time.Second):
		json.NewEncoder(w).Encode(map[string]any{"work": false})
	case <-r.Context().Done():
	}
}

func readStopTime() time.Time {
	sigMu.Lock()
	defer sigMu.Unlock()
	return sigStop
}

// controlState: what the extension checks between steps — is a library read waiting (do it first), and
// did he press Stop (end the read now)?
func controlState() map[string]any {
	mu.Lock()
	items := currentItems
	mu.Unlock()
	rn := readNowAt(items)
	pending := !rn.IsZero() && (snapTime("apple").Before(rn) || snapTime("sc").Before(rn))
	st := readStopTime()
	return map[string]any{"readPending": pending, "stop": !st.IsZero() && time.Since(st) < 15*time.Minute && rn.IsZero()}
}
