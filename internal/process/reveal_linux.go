//go:build linux

package process

import (
	"context"
	"net/url"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// RevealInFileManager 在 Linux 文件管理器中定位指定文件（优先使用 FileManager1 D-Bus 选中文件，回退到打开所在目录）。
func RevealInFileManager(targetPath string) error {
	resolved, err := resolveRevealTarget(targetPath)
	if err != nil {
		return err
	}
	if dbusSend, err := exec.LookPath("dbus-send"); err == nil && dbusSend != "" {
		// dbus-send 的 array:string: 以逗号分隔元素，路径中的逗号必须百分号编码。
		fileURL := strings.ReplaceAll((&url.URL{Scheme: "file", Path: resolved}).String(), ",", "%2C")
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := exec.CommandContext(
			ctx,
			dbusSend,
			"--session",
			"--print-reply=literal",
			"--dest=org.freedesktop.FileManager1",
			"--type=method_call",
			"/org/freedesktop/FileManager1",
			"org.freedesktop.FileManager1.ShowItems",
			"array:string:"+fileURL,
			"string:",
		).Run(); err == nil {
			return nil
		}
	}
	cmd := exec.Command("xdg-open", filepath.Dir(resolved))
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
