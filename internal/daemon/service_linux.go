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
	stopLegacy := func() { process.StopMonitors(monitorTargets()) }
	err := manageSystemd(action, unit, exe, args, run, stopLegacy)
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

func manageSystemd(action ServiceAction, unit serviceFile, exe string, args []string, run serviceCommand, stopLegacy func()) error {
	switch action {
	case ServiceInstall:
		if err := unit.write([]byte(BuildSystemdUnit(exe, args))); err != nil {
			return err
		}
		if _, err := run("daemon-reload"); err != nil {
			return err
		}
		// 先停止可能存在的手动监视器，避免新拉起的 systemd 服务因单实例锁冲突以退出码 0 静默退出。
		if stopLegacy != nil {
			stopLegacy()
		}
		if _, err := run("enable", systemdUnitName); err != nil {
			return err
		}
		// 无条件 restart，统一覆盖 inactive/active/activating/reloading 状态并加载最新配置。
		if _, err := run("restart", systemdUnitName); err != nil {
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
