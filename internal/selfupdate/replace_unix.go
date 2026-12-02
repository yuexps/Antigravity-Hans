//go:build !windows

package selfupdate

import (
	"fmt"
	"os"
)

// replaceExecutableInRoot 在受限目录句柄内通过同目录原子 rename 替换目标二进制（不跟随符号链接）。
func replaceExecutableInRoot(root *os.Root, newName, targetName string) error {
	if err := root.Rename(newName, targetName); err != nil {
		return fmt.Errorf("原子替换程序失败: %w", err)
	}
	return nil
}

// CleanupStaleBackup 在非 Windows 平台为空操作：Unix/macOS 采用原子 rename 替换，不生成 .old 备份，避免误删用户同名文件。
func CleanupStaleBackup(func() (string, error)) {}
