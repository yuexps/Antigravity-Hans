package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
	"antigravity-hans/internal/safeio"
)

// ServiceAction 指定对当前用户的后台守护服务执行的操作。
type ServiceAction string

const (
	ServiceInstall   ServiceAction = "install"
	ServiceUninstall ServiceAction = "uninstall"
	ServiceStatus    ServiceAction = "status"
)

// ServiceConfig 指定服务启动选项，未指定应用时默认托管普通版。
type ServiceConfig struct {
	App                     bool
	IDE                     bool
	AttachOnly              bool
	WithProxy               bool
	TrustExternalOverlay    bool
	TrustCustomTranslations bool
	NoTray                  bool
}

// BuildDaemonArgs 生成所有平台共用的后台启动参数。
func BuildDaemonArgs(cfg ServiceConfig) []string {
	args := []string{"--daemon", "--nogui"}
	for _, option := range []struct {
		enabled bool
		arg     string
	}{
		{cfg.App || !cfg.IDE, "--app"},
		{cfg.IDE, "--ide"},
		{cfg.AttachOnly, "--attach-only"},
		{cfg.WithProxy, "--with-proxy"},
		{cfg.TrustExternalOverlay, "--trust-external-overlay"},
		{cfg.TrustCustomTranslations, "--trust-custom-translations"},
		{cfg.NoTray, "--no-tray"},
	} {
		if option.enabled {
			args = append(args, option.arg)
		}
	}
	return args
}

// LogPath 返回当前平台的守护日志文件路径，平台没有独立日志文件时返回空字符串。
func LogPath() string {
	if app.IsMac {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, launchAgentLog)
		}
	}
	return ""
}

// ManageService 安装、卸载或查询平台提供的用户级后台服务。
func ManageService(action ServiceAction, cfg ServiceConfig) error {
	switch action {
	case ServiceInstall:
		if cfg.WithProxy && (!app.IsWindows || cfg.AttachOnly) {
			return errors.New("--with-proxy 仅支持 Windows，且不能与 --attach-only 共用")
		}
		if !cfg.App && !cfg.IDE {
			fmt.Println("[提示] 默认托管 Antigravity。IDE 推荐使用静态 --patch，也可加 --ide 启用守护。")
		}
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		warnTemporaryExecutable(exe)
		return managePlatformService(action, exe, BuildDaemonArgs(cfg))
	case ServiceUninstall, ServiceStatus:
		return managePlatformService(action, "", nil)
	default:
		return fmt.Errorf("未知的后台服务操作 %q，请使用 install、uninstall 或 status", action)
	}
}

func warnTemporaryExecutable(exe string) {
	temp, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		temp = os.TempDir()
	}
	if rel, err := filepath.Rel(temp, exe); strings.Contains(exe, "go-build") || (err == nil && filepath.IsLocal(rel)) {
		fmt.Println("[提示] 当前程序位于临时目录。为便于下次登录启动，请把正式二进制放在固定位置并从那里安装服务。")
	}
}

func monitorTargets() []app.Config {
	return []app.Config{app.DefaultNormal(), app.DefaultIDE()}
}

func printMonitorStatus() {
	printMonitorStatusWith(process.ReadActiveMonitor)
}

func printMonitorStatusWith(read func(app.Config) (int32, bool)) {
	for _, cfg := range monitorTargets() {
		if pid, running := read(cfg); running {
			fmt.Printf("%s 汉化监视正在运行 (PID: %d)\n", cfg.Name, pid)
		} else {
			fmt.Printf("%s 汉化监视未运行\n", cfg.Name)
		}
	}
}

type serviceCommand func(...string) (string, error)

func runServiceCommand(exe string) serviceCommand {
	return func(args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		output, err := exec.CommandContext(ctx, exe, args...).CombinedOutput()
		details := strings.TrimSpace(string(output))
		if err != nil {
			return details, fmt.Errorf("%s %s: %w (%s)", exe, strings.Join(args, " "), err, details)
		}
		return details, nil
	}
}

const maxServiceFileSize = 64 * 1024

type serviceFile struct {
	base string
	name string
}

func (f serviceFile) path() string { return filepath.Join(f.base, f.name) }

func (f serviceFile) open(create bool) (*os.Root, error) {
	var root *os.Root
	var err error
	if create {
		root, err = safeio.OpenOrCreateDirectory(f.base)
	} else {
		root, err = safeio.OpenDirectory(f.base)
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir := filepath.Dir(f.name)
	if create {
		if err := safeio.EnsureRootDirectory(root, dir); err != nil {
			return nil, err
		}
	}
	return safeio.OpenRootDirectory(root, dir)
}

func (f serviceFile) read() ([]byte, error) {
	root, err := f.open(false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	data, _, err := safeio.ReadRootRegularFile(root, filepath.Base(f.name), maxServiceFileSize)
	return data, err
}

func printServiceFile(file serviceFile) error {
	data, err := file.read()
	if errors.Is(err, os.ErrNotExist) {
		fmt.Printf("后台守护服务未安装 (%s)\n", file.path())
		return nil
	}
	if err != nil {
		return err
	}
	fmt.Printf("后台守护服务配置 (%s)\n%s\n", file.path(), strings.TrimSpace(string(data)))
	return nil
}

func (f serviceFile) write(data []byte) error {
	root, err := f.open(true)
	if err != nil {
		return err
	}
	defer root.Close()
	return safeio.WriteRootFileAtomic(root, filepath.Base(f.name), data, 0o644)
}

func (f serviceFile) remove() error {
	root, err := f.open(false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	name := filepath.Base(f.name)
	info, err := root.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("拒绝删除非普通服务文件: %s", f.path())
	}
	return root.Remove(name)
}
