package main

// Where a library read stands (Dec 4), shown in the app under "Read my libraries now" so he always knows
// it's working, and told right away when something interrupts it.
//   waiting  - Chrome is ready; it starts once he's been away from the laptop for 3 minutes
//   reading  - a read window is open
//   failed   - a read didn't finish (signed out, window closed, page didn't load) — what to do
//   offline  - Chrome on the laptop hasn't checked in (asleep, Chrome closed, companion can't reach it)

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type readState struct {
	State, Type, Detail, Reason string
	List                        string // the playlist being read
	At                          time.Time
}

var (
	readMu  sync.Mutex
	readCur readState
)

func setReadState(typ, state, detail string) {
	readMu.Lock()
	defer readMu.Unlock()
	if state == "waiting" && readCur.State == "reading" && time.Since(readCur.At) < 5*time.Minute {
		return // a read already under way
	}
	changed := readCur.State != state || readCur.Type != typ
	list := ""
	if detail != "" && (detail[0] < '0' || detail[0] > '9') {
		list, detail = detail, "" // a playlist's name, sent when its read starts
	} else if readCur.Type == typ {
		list = readCur.List // a song count for the same read: keep the name
	}
	readCur = readState{State: state, Type: typ, Detail: detail, List: list, At: time.Now()}
	if changed {
		go nudgeTick()
	}
}

func readResult(typ string, ok bool, reason string) {
	readMu.Lock()
	defer readMu.Unlock()
	go nudgeTick()
	if ok {
		readCur = readState{State: "read", Type: typ, List: readCur.List, At: time.Now()}
		return
	}
	readCur = readState{State: "failed", Type: typ, Reason: reason, At: time.Now()}
}

var readWhat = map[string]string{"library_apple": "your Apple Music library", "library_sc": "your SoundCloud likes", "library_playlist": "a DJ playlist", "library": "your libraries"}

// readReport: what the app shows. Empty when no read is pending.
func readReport(items []map[string]any) map[string]any {
	rn := readNowAt(items)
	if rn.IsZero() || !readDoneAt(items).Before(rn) {
		return nil
	}
	readMu.Lock()
	st := readCur
	readMu.Unlock()
	extMu.Lock()
	seen := extSeen
	extMu.Unlock()
	what := readWhat[st.Type]
	if what == "" {
		what = "your libraries"
	}
	if st.Type == "library_playlist" && st.List != "" {
		what = "your playlist “" + st.List + "”"
	}
	out := map[string]any{"since": rn.Format(time.RFC3339)}
	switch {
	case seen.IsZero() || time.Since(seen) > 4*time.Minute:
		out["state"] = "offline"
		out["say"] = "Clean Crate can’t reach Chrome on your laptop. Make sure the laptop is awake (lid open) and Chrome is open."
	case st.State == "failed" && st.At.After(rn) && strings.Contains(st.Reason, "visible window"):
		out["state"] = "waiting"
		out["say"] = "Chrome paused the background read of " + what + ". It will finish in a window once you’ve been away from the laptop for 3 minutes."
	case st.State == "failed" && st.At.After(rn):
		out["state"] = "failed"
		switch st.Reason {
		case "signed_out":
			out["say"] = "Couldn’t read " + what + ": you’re signed out in Chrome on your laptop. Sign in there, then tap Read my libraries now again."
		case "library read incomplete":
			out["say"] = "The read of " + what + " stopped partway (the window was closed or the laptop was used). Tap Read my libraries now to try again."
		default:
			out["say"] = "Couldn’t read " + what + " (" + st.Reason + "). Tap Read my libraries now to try again."
		}
	case st.State == "paused" && st.At.After(rn):
		out["state"] = "failed"
		out["say"] = "Reading " + what + " failed three times in a row, so Clean Crate paused it. Check that you’re signed in on the laptop, then tap Read my libraries now."
	case st.State == "reading" && time.Since(st.At) < 8*time.Minute:
		out["state"] = "reading"
		out["say"] = "Reading " + what + " in the background…"
		if n := st.Detail; n != "" && n[0] >= '0' && n[0] <= '9' {
			out["say"] = "Reading " + what + " in the background… " + n + " songs so far"
			out["n"] = n
		}
	case st.State == "read" && st.At.After(rn) && time.Since(st.At) < 3*time.Minute:
		// one library done, the next one starting (no "queued" flash in between)
		out["state"] = "reading"
		out["say"] = "Finished " + what + ". Reading the next one…"
	case time.Since(rn) > 10*time.Minute:
		diagMu.Lock()
		last := diagLast
		diagMu.Unlock()
		out["state"] = "failed"
		out["say"] = "The read hasn’t started after " + fmt.Sprint(int(time.Since(rn).Minutes())) + " minutes, so something is holding it up."
		if last != "" {
			out["say"] = out["say"].(string) + " Last thing Chrome reported: " + last
		}
		out["say"] = out["say"].(string) + " Tap Read my libraries now to try again."
	default:
		out["state"] = "waiting"
		out["say"] = "Queued. Starting in a few seconds…"
		diagMu.Lock()
		last, at := diagLast, diagAt
		diagMu.Unlock()
		if time.Since(rn) > 45*time.Second && time.Since(at) < 2*time.Minute && !strings.Contains(last, "library_") {
			out["say"] = "Queued. Clean Crate is finishing one other step first, then your read starts."
		}
	}
	return out
}

var (
	diagMu   sync.Mutex
	diagLast string
	diagAt   time.Time
)

// writeDiag keeps the last 300 extension notes in _Clean Crate/extension-diag.txt (newest last).
func writeDiag(msg string) {
	diagMu.Lock()
	defer diagMu.Unlock()
	diagLast, diagAt = msg, time.Now()
	if cfg.Assets == "" || cfg.DryRun {
		return
	}
	p := filepath.Join(cfg.Assets, "_Clean Crate", "extension-diag.txt")
	b, _ := os.ReadFile(p)
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	lines = append(lines, time.Now().Format("01-02 15:04:05")+"  "+msg)
	if len(lines) > 300 {
		lines = lines[len(lines)-300:]
	}
	os.WriteFile(p, []byte(strings.TrimLeft(strings.Join(lines, "\n"), "\n")+"\n"), 0o644)
}
