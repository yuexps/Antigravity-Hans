//go:build !windows

package selfupdate

import (
	"fmt"
	"os"
)

// replaceExecutable 在 Unix 上保留或赋予可执行权限并通过同目录原子 rename 替换目标二进制。
func replaceExecutable(newPath, targetPath string) error {
	mode := os.FileMode(0o755)
	if info, err := os.Stat(targetPath); err == nil {
		mode = info.Mode().Perm() | 0o700
	}
	if err := os.Chmod(newPath, mode); err != nil {
		return fmt.Errorf("设置可执行权限失败: %w", err)
	}
	if err := os.Rename(newPath, targetPath); err != nil {
		return fmt.Errorf("原子替换程序失败: %w", err)
	}
	return nil
}
