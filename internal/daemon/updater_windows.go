package daemon

import (
	"path/filepath"
	"strings"
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
	"antigravity-hans/internal/safeio"
)

func isUpdaterName(name string) bool { return name == "update.exe" }

func inspectUpdater(procs []*goprocess.Process, cfg app.Config, mainExe, lastExe string) bool {
	knownPaths := []string{mainExe, lastExe}
	if mainExe == "" {
		knownPaths = append(knownPaths, cfg.PossiblePaths...)
	}
	for _, p := range procs {
		if !process.IsCurrentUserProcess(p) {
			continue
		}
		exe, err := p.Exe()
		if err != nil || !strings.EqualFold(filepath.Base(exe), "Update.exe") {
			continue
		}
		for _, knownExe := range knownPaths {
			if sameUpdaterProduct(exe, knownExe) {
				return true
			}
		}
	}
	return false
}

func sameUpdaterProduct(updater, mainExe string) bool {
	if !filepath.IsAbs(updater) || !filepath.IsAbs(mainExe) {
		return false
	}
	dir := filepath.Dir(mainExe)
	updaterDir := filepath.Dir(updater)
	return safeio.SamePath(dir, updaterDir) ||
		(strings.HasPrefix(strings.ToLower(filepath.Base(dir)), "app-") && safeio.SamePath(filepath.Dir(dir), updaterDir))
}

func bundleModTime(exe string) time.Time { return executableModTime(exe) }
