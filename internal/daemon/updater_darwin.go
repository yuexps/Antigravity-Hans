package daemon

import (
	"path/filepath"
	"strings"
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
)

func isUpdaterName(name string) bool { return strings.Contains(name, "shipit") }

func inspectUpdater(procs []*goprocess.Process, cfg app.Config, _, _ string) bool {
	for _, p := range procs {
		if !process.IsCurrentUserProcess(p) {
			continue
		}
		exe, _ := p.Exe()
		args, _ := p.CmdlineSlice()
		for _, value := range append(args, exe) {
			if isProductShipIt(value, cfg.IsIDE()) {
				return true
			}
		}
	}
	return false
}

func isProductShipIt(value string, ide bool) bool {
	value = strings.ToLower(value)
	if !strings.Contains(value, "antigravity") {
		return false
	}
	isIDE := strings.Contains(value, "antigravity ide") || strings.Contains(value, "antigravity-ide") ||
		strings.Contains(value, "antigravity.ide")
	return isIDE == ide
}

func bundleModTime(exe string) time.Time {
	if modified := executableModTime(filepath.Join(filepath.Dir(exe), "..", "Info.plist")); !modified.IsZero() {
		return modified
	}
	return executableModTime(exe)
}
