package daemon

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"antigravity-hans/internal/process"
	"antigravity-hans/internal/safeio"
)

func managePlatformService(action ServiceAction, exe string, args []string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	svc := launchAgent{
		file:       serviceFile{base: home, name: filepath.Join("Library", "LaunchAgents", launchAgentLabel+".plist")},
		log:        serviceFile{base: home, name: launchAgentLog},
		domain:     fmt.Sprintf("gui/%d", os.Getuid()),
		run:        runServiceCommand("/bin/launchctl"),
		stopLegacy: func() { process.StopMonitors(monitorTargets()) },
	}
	err = svc.manage(action, exe, args)
	switch action {
	case ServiceInstall:
		if err != nil {
			return err
		}
		fmt.Printf("[成功] 已安装后台守护服务。日志位于 %s\n", svc.log.path())
		for _, dir := range []string{"/Applications", filepath.Join(home, "Applications")} {
			if safeio.FileExists(filepath.Join(dir, "Antigravity 中文.app")) {
				fmt.Println("[提示] 现在可直接打开官方 Antigravity.app。旧的「Antigravity 中文.app」包装图标可随时删除。")
				break
			}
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

type launchAgent struct {
	file       serviceFile
	log        serviceFile
	domain     string
	run        serviceCommand
	stopLegacy func()
}

func (a launchAgent) manage(action ServiceAction, exe string, args []string) error {
	target := a.domain + "/" + launchAgentLabel
	switch action {
	case ServiceInstall:
		plist, err := BuildLaunchAgentPlist(exe, args, a.log.path())
		if err != nil {
			return err
		}
		if err := a.prepareLog(); err != nil {
			return err
		}
		if err := a.file.write(plist); err != nil {
			return err
		}
		if err := a.bootout(target); err != nil {
			return err
		}
		if a.stopLegacy != nil {
			a.stopLegacy()
		}
		// 先 enable 再 bootstrap，由 RunAtLoad=true 直接拉起一次，避免 kickstart -k 与首次加载争抢锁文件。
		for _, cmd := range [][]string{{"enable", target}, {"bootstrap", a.domain, a.file.path()}} {
			if _, err := a.run(cmd...); err != nil {
				return err
			}
		}
	case ServiceUninstall:
		if err := a.bootout(target); err != nil {
			return err
		}
		return a.file.remove()
	case ServiceStatus:
		fileErr := printServiceFile(a.file)
		state, err := a.run("print", target)
		if launchAgentMissing(state) && err != nil {
			fmt.Println("launchd 守护服务当前未加载")
			return fileErr
		}
		if err == nil {
			status, pid := launchAgentState(state)
			fmt.Printf("launchd 守护服务状态: %s\n", status)
			if pid != "" {
				fmt.Printf("launchd 守护服务 PID: %s\n", pid)
			}
		}
		return errors.Join(fileErr, err)
	}
	return nil
}

func launchAgentState(output string) (state, pid string) {
	state = "未知"
	for _, line := range strings.Split(output, "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), " = ")
		if !ok {
			continue
		}
		switch key {
		case "state":
			if state == "未知" {
				state = value
			}
		case "pid":
			if pid == "" {
				pid = value
			}
		}
	}
	return state, pid
}

func (a launchAgent) bootout(target string) error {
	output, err := a.run("bootout", target)
	if err != nil && launchAgentMissing(output) {
		return nil
	}
	return err
}

func launchAgentMissing(output string) bool {
	output = strings.ToLower(output)
	return strings.Contains(output, "no such process") ||
		strings.Contains(output, "could not find service") ||
		strings.Contains(output, "could not find specified service")
}

func (a launchAgent) prepareLog() error {
	root, err := a.log.open(true)
	if err != nil {
		return err
	}
	defer root.Close()
	info, err := root.Lstat(filepath.Base(a.log.name))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("日志路径必须是普通文件: %s", a.log.path())
	}
	return safeio.VerifyMonitorStorage(info)
}
