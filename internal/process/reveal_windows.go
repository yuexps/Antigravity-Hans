//go:build windows

package process

import "os/exec"

// RevealInFileManager 在 Windows 资源管理器中定位并选中指定文件。
func RevealInFileManager(targetPath string) error {
	resolved, err := resolveRevealTarget(targetPath)
	if err != nil {
		return err
	}
	return exec.Command("explorer.exe", "/select,"+resolved).Start()
}
