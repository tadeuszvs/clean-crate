//go:build windows

package main

import (
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"
)

const createNoWindow = 0x08000000

func appDataDir() string {
	if d := os.Getenv("CC_HOME"); d != "" {
		return d
	}
	return filepath.Join(os.Getenv("LOCALAPPDATA"), "CleanCrate")
}

func hidden(c *exec.Cmd) *exec.Cmd {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	return c
}

func run(bin string, args ...string) ([]byte, error) {
	c := hidden(exec.Command(bin, args...))
	return c.Output()
}

func ffmpegBin() string  { return filepath.Join(dataDir, "ffmpeg.exe") }
func ffprobeBin() string { return filepath.Join(dataDir, "ffprobe.exe") }

// recycle sends a file to the Recycle Bin (recoverable), never a hard delete.
func recycle(path string) error {
	c := hidden(exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command",
		"Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:CC_DEL,'OnlyErrorDialogs','SendToRecycleBin')"))
	c.Env = append(os.Environ(), "CC_DEL="+path)
	if out, err := c.CombinedOutput(); err != nil {
		return &os.PathError{Op: "recycle", Path: path, Err: errString(string(out))}
	}
	if _, err := os.Stat(path); err == nil {
		return &os.PathError{Op: "recycle", Path: path, Err: errString("still there")}
	}
	return nil
}

func notify(msg string) {
	user32 := syscall.NewLazyDLL("user32.dll")
	box := user32.NewProc("MessageBoxW")
	t, _ := syscall.UTF16PtrFromString(msg)
	c, _ := syscall.UTF16PtrFromString("Clean Crate Companion")
	box.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), 0x40) // MB_ICONINFORMATION
}

// installIfNeeded: when started from anywhere but its home folder, copy itself (and ffmpeg) to
// %LOCALAPPDATA%\CleanCrate, pair from pair.txt, start with Windows, launch, and exit.
func installIfNeeded() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	src := filepath.Dir(exe)
	if samePath(src, dataDir) {
		return false
	}
	// stop an older running copy so its files can be replaced
	if req, err := http.NewRequest("GET", "http://127.0.0.1:47823/quit", nil); err == nil {
		req.Header.Set("X-Clean-Crate", "quit")
		(&http.Client{Timeout: 3 * time.Second}).Do(req)
	}
	time.Sleep(1500 * time.Millisecond)
	home, _ := os.UserHomeDir()
	var c Config
	loadJSON(filepath.Join(dataDir, "config.json"), &c)
	if u, err := pairFrom(src); err == nil {
		c.SyncURL = u
	}
	if c.Assets == "" && c.SyncURL != "" { // paired with pair.txt (the original setup): his Rekordbox folders
		c.Assets = filepath.Join(home, "Music", "Rekordbox Assets")
		c.Bad = filepath.Join(home, "Music", "Rekordbox Assets BADQUALITY")
		c.Downloads = filepath.Join(home, "Downloads")
	}
	if c.Since == 0 {
		c.Since = time.Now().UnixMilli()
	}
	dst := filepath.Join(dataDir, "CleanCrateCompanion.exe")
	for _, f := range [][2]string{{exe, dst}, {filepath.Join(src, "ffmpeg.exe"), ffmpegBin()}, {filepath.Join(src, "ffprobe.exe"), ffprobeBin()}} {
		if _, err := os.Stat(f[0]); err != nil {
			continue
		}
		if err := copyFile(f[0], f[1]); err != nil {
			notify("Couldn't install Clean Crate Companion: " + err.Error())
			return true
		}
	}
	if _, err := os.Stat(ffmpegBin()); err != nil {
		notify("ffmpeg.exe and ffprobe.exe must be in the same folder as the app.")
		return true
	}
	saveJSON(filepath.Join(dataDir, "config.json"), c)
	hidden(exec.Command("reg.exe", "add", `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, "/v", "CleanCrateCompanion",
		"/t", "REG_SZ", "/d", `"`+dst+`"`, "/f")).Run()
	if err := exec.Command(dst).Start(); err != nil {
		notify("Installed, but couldn't start: " + err.Error())
		return true
	}
	if len(os.Args) > 1 && os.Args[1] == "--update" {
		return true // silent self-update
	}
	if c.SyncURL == "" {
		return true // the running copy opens the setup page in the browser
	}
	notify("Clean Crate Companion is installed and running in the background.\n\nIt starts with Windows and files crate tracks you download (purchases and free downloads) into your DJ folder.")
	return true
}

// checkUpdate: a newer CleanCrateCompanion.exe dropped into Downloads\Clean Crate Companion installs
// itself silently (it stops this copy, replaces it and starts again).
func checkUpdate() {
	src := filepath.Join(cfg.Downloads, "Clean Crate Companion", "CleanCrateCompanion.exe")
	sf, err := os.Stat(src)
	if err != nil {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	of, err := os.Stat(exe)
	if err != nil || !sf.ModTime().After(of.ModTime()) || time.Since(sf.ModTime()) < 20*time.Second {
		return
	}
	if err := exec.Command(src, "--update").Start(); err == nil {
		log.Println("updating from", src)
	}
}

func openBrowser(u string) {
	hidden(exec.Command("rundll32", "url.dll,FileProtocolHandler", u)).Start()
}
