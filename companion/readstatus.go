package main

// Where a library read stands (Dec 4), shown in the app under "Read my libraries now" so he always knows
// it's working, and told right away when something interrupts it.
//   waiting  - Chrome is ready; it starts once he's been away from the laptop for 3 minutes
//   reading  - a read window is open
//   failed   - a read didn't finish (signed out, window closed, page didn't load) — what to do
//   offline  - Chrome on the laptop hasn't checked in (asleep, Chrome closed, companion can't reach it)

import (
	"strings"
	"sync"
	"time"
)

type readState struct {
	State, Type, Detail, Reason string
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
	readCur = readState{State: state, Type: typ, Detail: detail, At: time.Now()}
}

func readResult(typ string, ok bool, reason string) {
	readMu.Lock()
	defer readMu.Unlock()
	if ok {
		readCur = readState{State: "read", Type: typ, At: time.Now()}
		return
	}
	readCur = readState{State: "failed", Type: typ, Reason: reason, At: time.Now()}
}

var readWhat = map[string]string{"library_apple": "your Apple Music library", "library_sc": "your SoundCloud likes", "library_playlist": "a DJ playlist", "library": "your libraries"}

// readReport: what the app shows. Empty when no read is pending.
func readReport(items []map[string]any) map[string]any {
	rn := readNowAt(items)
	pending := snapTime("apple").Before(rn) || snapTime("sc").Before(rn)
	if !pending {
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
	default:
		out["state"] = "waiting"
		out["say"] = "Ready. It starts once you’ve been away from the laptop for 3 minutes (no typing or mouse)."
	}
	return out
}
