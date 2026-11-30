//go:build darwin || linux

package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"antigravity-hans/internal/process"
)

func printMonitorStatus() {
	printMonitorStatusWith(process.ReadActiveMonitor)
}

type serviceCommand func(...string) (string, error)

func runServiceCommand(exe string) serviceCommand {
	return func(args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, args...)
		// 强制英文输出，避免中文 Linux/macOS 系统下 systemctl/launchctl 报错文本本地化导致状态匹配失效。
		cmd.Env = append(os.Environ(), "LC_ALL=C", "LANG=C")
		output, err := cmd.CombinedOutput()
		details := strings.TrimSpace(string(output))
		if err != nil {
			return details, fmt.Errorf("%s %s: %w (%s)", exe, strings.Join(args, " "), err, details)
		}
		return details, nil
	}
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
