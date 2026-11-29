//go:build linux

package process

import (
	"net/url"
	"os/exec"
	"path/filepath"
)

// RevealInFileManager 在 Linux 文件管理器中定位指定文件（优先使用 FileManager1 D-Bus 选中文件，回退到打开所在目录）。
func RevealInFileManager(targetPath string) error {
	resolved, err := resolveRevealTarget(targetPath)
	if err != nil {
		return err
	}
	if dbusSend, err := exec.LookPath("dbus-send"); err == nil && dbusSend != "" {
		fileURL := (&url.URL{Scheme: "file", Path: resolved}).String()
		if err := exec.Command(
			dbusSend,
			"--session",
			"--dest=org.freedesktop.FileManager1",
			"--type=method_call",
			"/org/freedesktop/FileManager1",
			"org.freedesktop.FileManager1.ShowItems",
			"array:string:"+fileURL,
			"string:",
		).Start(); err == nil {
			return nil
		}
	}
	return exec.Command("xdg-open", filepath.Dir(resolved)).Start()
}
