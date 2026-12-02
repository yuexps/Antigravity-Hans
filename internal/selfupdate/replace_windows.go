//go:build windows

package selfupdate

import (
	"fmt"
	"os"
	"path/filepath"

	"antigravity-hans/internal/safeio"
)

// replaceExecutableInRoot 在受限目录句柄内替换 Windows 可执行文件：
// NTFS 允许对正在运行的 EXE 执行同卷重命名（仅禁止直接覆盖/删除），因此先将运行中的旧程序
// 改名为 .old，再将校验后的新文件改名到位；若移入失败则显式回滚并检查回滚结果。
func replaceExecutableInRoot(root *os.Root, newName, targetName string) error {
	return replaceExecutableInRootWith(root, newName, targetName, root.Rename)
}

func replaceExecutableInRootWith(root *os.Root, newName, targetName string, rename func(oldname, newname string) error) error {
	backupName := targetName + ".old"
	if info, err := root.Lstat(backupName); err == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("备份路径 %s 不是普通文件，已中止替换", backupName)
		}
		if err := root.Remove(backupName); err != nil {
			return fmt.Errorf("清理历史备份 %s 失败: %w", backupName, err)
		}
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("检查历史备份 %s 失败: %w", backupName, err)
	}

	if err := rename(targetName, backupName); err != nil {
		return fmt.Errorf("暂存旧程序失败: %w", err)
	}
	if err := rename(newName, targetName); err != nil {
		if rbErr := rename(backupName, targetName); rbErr != nil {
			return fmt.Errorf("写入新程序失败: %w；且回滚旧程序失败（旧程序备份保留在 %s）: %v", err, backupName, rbErr)
		}
		return fmt.Errorf("写入新程序失败（已回滚恢复旧程序）: %w", err)
	}
	return nil
}

// CleanupStaleBackup 通过受限目录句柄清理上次 Windows 热更新遗留的普通 .old 备份文件（不跟随符号链接）。
func CleanupStaleBackup(exeFn func() (string, error)) {
	exePath, err := ResolveExecutable(exeFn)
	if err != nil {
		return
	}
	root, err := safeio.OpenDirectory(filepath.Dir(exePath))
	if err != nil {
		return
	}
	defer root.Close()
	backupName := filepath.Base(exePath) + ".old"
	info, err := root.Lstat(backupName)
	if err != nil || !info.Mode().IsRegular() {
		return
	}
	_ = root.Remove(backupName)
}
