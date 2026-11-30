package daemon

import (
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
)

const (
	runRegistryPath = `Software\Microsoft\Windows\CurrentVersion\Run`
	runRegistryName = "AntigravityHansDaemon"
)

func managePlatformService(action ServiceAction, exe string, args []string) error {
	return manageWindowsService(action, exe, args, windowsServiceOps{
		writeRun:  writeRunValue,
		readRun:   readRunValue,
		removeRun: removeRunValue,
		monitor:   process.ReadActiveMonitor,
		start:     startDetachedDaemon,
		stop:      func() { process.StopMonitors(monitorTargets()) },
	})
}

type windowsServiceOps struct {
	writeRun  func(string) error
	readRun   func() (string, error)
	removeRun func() error
	monitor   func(app.Config) (int32, bool)
	start     func(string, []string) error
	stop      func()
}

func manageWindowsService(action ServiceAction, exe string, args []string, ops windowsServiceOps) error {
	switch action {
	case ServiceInstall:
		if err := ops.writeRun(windows.ComposeCommandLine(append([]string{exe}, args...))); err != nil {
			return err
		}
		// 重装或扩展目标时先停掉旧守护，确保新参数/新版本生效且不产生双托盘。
		if ops.stop != nil {
			ops.stop()
		}
		if err := ops.start(exe, args); err != nil {
			return fmt.Errorf("已写入登录自启配置，立即启动失败: %w", err)
		}
		fmt.Println("[成功] 已配置后台守护服务登录自启。")
	case ServiceUninstall:
		err := ops.removeRun()
		if err != nil && !errors.Is(err, registry.ErrNotExist) {
			return err
		}
		ops.stop()
	case ServiceStatus:
		value, err := ops.readRun()
		if errors.Is(err, registry.ErrNotExist) {
			fmt.Println("后台守护服务未安装")
			err = nil
		} else if err == nil {
			fmt.Println("后台守护服务登录自启配置")
			fmt.Println(value)
		}
		printMonitorStatusWith(ops.monitor)
		return err
	}
	return nil
}

func startDetachedDaemon(exe string, args []string) error {
	cmd := exec.Command(exe, args...)
	cmd.Dir = filepath.Dir(exe)
	process.SetSysProcAttr(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func writeRunValue(value string) error {
	key, _, err := registry.CreateKey(registry.CURRENT_USER, runRegistryPath, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	return key.SetStringValue(runRegistryName, value)
}

func removeRunValue() error {
	key, err := registry.OpenKey(registry.CURRENT_USER, runRegistryPath, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	return key.DeleteValue(runRegistryName)
}

func readRunValue() (string, error) {
	key, err := registry.OpenKey(registry.CURRENT_USER, runRegistryPath, registry.QUERY_VALUE)
	if err != nil {
		return "", err
	}
	defer key.Close()
	value, _, err := key.GetStringValue(runRegistryName)
	return value, err
}
