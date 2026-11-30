package daemon

import (
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
)

func isUpdaterName(string) bool { return false }

func inspectUpdater([]*goprocess.Process, app.Config, string, string) bool { return false }

func bundleModTime(exe string) time.Time { return executableModTime(exe) }
