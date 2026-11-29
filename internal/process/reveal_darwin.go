//go:build darwin

package process

import "os/exec"

// RevealInFileManager 在 Finder 中定位并选中指定文件。
func RevealInFileManager(targetPath string) error {
	resolved, err := resolveRevealTarget(targetPath)
	if err != nil {
		return err
	}
	return exec.Command("/usr/bin/open", "-R", resolved).Start()
}
