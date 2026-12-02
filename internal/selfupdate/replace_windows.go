//go:build windows

package selfupdate

import (
	"fmt"
	"os"
)

// replaceExecutable 在 Windows 上通过先重命名运行中旧程序为 .old 再移入新文件实现安全替换，失败时自动回滚。
func replaceExecutable(newPath, targetPath string) error {
	backupPath := targetPath + ".old"
	_ = os.Remove(backupPath)
	if err := os.Rename(targetPath, backupPath); err != nil {
		return fmt.Errorf("暂存旧程序失败: %w", err)
	}
	if err := os.Rename(newPath, targetPath); err != nil {
		_ = os.Rename(backupPath, targetPath)
		return fmt.Errorf("写入新程序失败: %w", err)
	}
	return nil
}
