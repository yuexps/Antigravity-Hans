package daemon

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"antigravity-hans/internal/process"
)

func managePlatformService(action ServiceAction, exe string, args []string) error {
	base, dir := os.Getenv("XDG_CONFIG_HOME"), "systemd"
	if !filepath.IsAbs(base) {
		var err error
		base, err = os.UserHomeDir()
		if err != nil {
			return err
		}
		dir = filepath.Join(".config", dir)
	}
	unit := serviceFile{base: base, name: filepath.Join(dir, "user", systemdUnitName)}
	systemctl := runServiceCommand("systemctl")
	run := func(args ...string) (string, error) { return systemctl(append([]string{"--user"}, args...)...) }
	err := manageSystemd(action, unit, exe, args, run)
	switch action {
	case ServiceInstall:
		if err == nil {
			fmt.Printf("[成功] 已安装后台守护服务 (%s)。\n", unit.path())
		}
	case ServiceUninstall:
		if err == nil {
			process.StopMonitors(monitorTargets())
		}
	case ServiceStatus:
		printMonitorStatus()
	}
	return err
}

func manageSystemd(action ServiceAction, unit serviceFile, exe string, args []string, run serviceCommand) error {
	switch action {
	case ServiceInstall:
		state, _ := run("is-active", systemdUnitName)
		if err := unit.write([]byte(BuildSystemdUnit(exe, args))); err != nil {
			return err
		}
		if _, err := run("daemon-reload"); err != nil {
			return err
		}
		if _, err := run("enable", "--now", systemdUnitName); err != nil {
			return err
		}
		if state == "active" {
			// enable --now 不会重启活动单元，重新安装时应加载新参数。
			_, err := run("restart", systemdUnitName)
			return err
		}
	case ServiceUninstall:
		details, err := run("disable", "--now", systemdUnitName)
		if err != nil && !unitMissing(details) {
			return err
		}
		if err := unit.remove(); err != nil {
			return err
		}
		_, err = run("daemon-reload")
		return err
	case ServiceStatus:
		fileErr := printServiceFile(unit)
		state, stateErr := run("is-active", systemdUnitName)
		fmt.Printf("systemd 用户服务状态: %s\n", state)
		switch state {
		case "inactive", "failed", "unknown":
			stateErr = nil
		}
		return errors.Join(fileErr, stateErr)
	}
	return nil
}

func unitMissing(output string) bool {
	return strings.Contains(output, systemdUnitName) &&
		(strings.Contains(output, "not loaded") || strings.Contains(output, "does not exist") || strings.Contains(output, "not found"))
}
