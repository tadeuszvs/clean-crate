package main

// First run without a pairing: the companion opens http://127.0.0.1:47823/setup in the browser.
// He types the 6-character code the Clean Crate app shows (Settings → Set up your computer) and
// picks his music folders; the companion swaps the code for his crate link and starts working.

import (
	"encoding/json"
	"html"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var helperURL = "https://clean-crate-lookup.tadeusz-c41.workers.dev"

var setupDone = make(chan struct{})

func defaultFolders(c *Config) {
	home, _ := os.UserHomeDir()
	if c.Assets == "" {
		c.Assets = filepath.Join(home, "Music", "Clean Crate")
	}
	if c.Bad == "" {
		c.Bad = c.Assets + " Low quality"
	}
	if c.Downloads == "" {
		c.Downloads = filepath.Join(home, "Downloads")
	}
	if c.Since == 0 {
		c.Since = time.Now().UnixMilli()
	}
}

const setupPage = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Set up Clean Crate</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#111;color:#eee;max-width:520px;margin:40px auto;padding:0 20px}
h1{font-size:24px}label{display:block;margin:18px 0 6px;color:#bbb}input{width:100%;box-sizing:border-box;padding:12px;font-size:18px;border-radius:10px;border:1px solid #444;background:#1b1b1b;color:#fff}
#code{letter-spacing:4px;text-transform:uppercase;font-size:24px}button{margin-top:24px;padding:14px 22px;font-size:17px;border:0;border-radius:12px;background:#f5c518;color:#111;font-weight:700;cursor:pointer}
.hint{color:#999;font-size:14px}.err{color:#ff7b7b}.ok{color:#7bffa1}</style></head><body>
<h1>Set up Clean Crate on this computer</h1>
<p class="hint">In the Clean Crate app, on the Home page under <b>Get set up → Connect your computer</b>, tap <b>Get a code</b>.</p>
<form method="post" action="/setup">
<label for="code">Code from the app</label><input id="code" name="code" placeholder="ABC-123" autocomplete="off" required value="{{code}}">
<label for="assets">Your DJ music folder</label><input id="assets" name="assets" value="{{assets}}">
<p class="hint">Downloads you keep are filed here by genre. Use the folder your DJ software already reads, or keep this one.</p>
<label for="bad">Folder for low-quality files</label><input id="bad" name="bad" value="{{bad}}">
<label for="dl">Your downloads folder</label><input id="dl" name="dl" value="{{dl}}">
<button type="submit">Connect</button></form><p class="{{cls}}">{{msg}}</p></body></html>`

func renderSetup(w http.ResponseWriter, c Config, code, msg, cls string) {
	r := strings.NewReplacer("{{code}}", html.EscapeString(code), "{{assets}}", html.EscapeString(c.Assets),
		"{{bad}}", html.EscapeString(c.Bad), "{{dl}}", html.EscapeString(c.Downloads), "{{msg}}", html.EscapeString(msg), "{{cls}}", cls)
	w.Header().Set("content-type", "text/html; charset=utf-8")
	w.Write([]byte(r.Replace(setupPage)))
}

// setupHandler serves the setup page; true when it handled the request.
func setupHandler(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path != "/setup" {
		return false
	}
	mu.Lock()
	c := cfg
	mu.Unlock()
	defaultFolders(&c)
	if c.SyncURL != "" && r.Method != http.MethodPost {
		renderSetup(w, c, "", "This computer is connected. You can close this page.", "ok")
		return true
	}
	if r.Method != http.MethodPost {
		renderSetup(w, c, "", "", "")
		return true
	}
	// only from the page itself: a website can't post a form here without a matching Origin
	if o := r.Header.Get("Origin"); o != "" && o != "http://127.0.0.1:47823" && o != "http://localhost:47823" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return true
	}
	r.ParseForm()
	code := strings.TrimSpace(r.FormValue("code"))
	for k, v := range map[string]*string{"assets": &c.Assets, "bad": &c.Bad, "dl": &c.Downloads} {
		if x := strings.TrimSpace(r.FormValue(k)); x != "" {
			*v = filepath.Clean(x)
		}
	}
	key, err := claimCode(code)
	if err != nil {
		renderSetup(w, c, code, err.Error(), "err")
		return true
	}
	for _, d := range []string{c.Assets, c.Bad} {
		os.MkdirAll(d, 0o755)
	}
	c.SyncURL = helperURL + "/sync?key=" + url.QueryEscape(key)
	if !cfg.DryRun {
		saveJSON(filepath.Join(dataDir, "config.json"), c)
	}
	mu.Lock()
	wasNew := cfg.SyncURL == ""
	cfg = c
	mu.Unlock()
	renderSetup(w, c, "", "Connected! Clean Crate now works in the background. You can close this page.", "ok")
	if wasNew {
		close(setupDone)
	}
	return true
}

func claimCode(code string) (string, error) {
	r, err := (&http.Client{Timeout: 20 * time.Second}).Get(helperURL + "/pair/claim?code=" + url.QueryEscape(code))
	if err != nil {
		return "", errString("Couldn't reach Clean Crate. Check the internet connection and try again.")
	}
	defer r.Body.Close()
	var j struct {
		Key   string `json:"key"`
		Error string `json:"error"`
	}
	json.NewDecoder(r.Body).Decode(&j)
	if j.Key == "" {
		if j.Error == "" {
			j.Error = "That code didn't work. Get a new one in the app."
		}
		return "", errString(j.Error)
	}
	return j.Key, nil
}
