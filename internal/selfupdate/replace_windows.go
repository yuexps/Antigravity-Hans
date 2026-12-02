//go:build windows

package selfupdate

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"antigravity-hans/internal/safeio"
)

const (
	backupNameInfix       = ".hans-update-"
	backupNameSuffix      = ".old"
	pendingBackupRelPath  = "antigravity-hans/pending-update-backup.json"
	maxPendingBackupBytes = 4096
)

var backupStateDirFn = os.UserConfigDir

type pendingBackupRecord struct {
	Dir        string `json:"dir"`
	BackupName string `json:"backupName"`
}

func isOwnedBackupName(backupName, exeBase string) bool {
	if backupName == "" || exeBase == "" || filepath.Base(backupName) != backupName {
		return false
	}
	prefix := exeBase + backupNameInfix
	if !strings.HasPrefix(backupName, prefix) || !strings.HasSuffix(backupName, backupNameSuffix) {
		return false
	}
	token := strings.TrimSuffix(strings.TrimPrefix(backupName, prefix), backupNameSuffix)
	return len(token) == 32 && isLowerHex(token)
}

func isLowerHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return len(s) > 0
}

func savePendingBackupRecord(targetDir, backupName string) {
	cfgDir, err := backupStateDirFn()
	if err != nil || strings.TrimSpace(cfgDir) == "" {
		return
	}
	root, err := safeio.OpenOrCreateDirectory(cfgDir)
	if err != nil {
		return
	}
	defer root.Close()
	data, err := json.Marshal(pendingBackupRecord{
		Dir:        filepath.Clean(targetDir),
		BackupName: backupName,
	})
	if err != nil {
		return
	}
	_ = safeio.WriteRootFileAtomic(root, filepath.FromSlash(pendingBackupRelPath), data, 0o600)
}

// replaceExecutableInRoot 在受限目录句柄内替换 Windows 可执行文件：
// NTFS 允许对正在运行的 EXE 执行同卷重命名（仅禁止直接覆盖/删除），因此先将运行中的旧程序
// 改名为带随机后缀的自更新专属备份名，绝不覆写或删除用户手工创建的 .old 文件；
// 若移入失败则显式回滚并检查回滚结果；成功后登记备份记录供新版本启动后精准清理。
func replaceExecutableInRoot(root *os.Root, targetDir, newName, targetName string) error {
	_, err := replaceExecutableInRootWith(root, targetDir, newName, targetName, root.Rename)
	return err
}

func replaceExecutableInRootWith(root *os.Root, targetDir, newName, targetName string, rename func(oldname, newname string) error) (string, error) {
	var backupName string
	for range 5 {
		candidate, err := randomTempName(targetName+backupNameInfix, backupNameSuffix)
		if err != nil {
			return "", fmt.Errorf("生成旧程序备份名失败: %w", err)
		}
		if _, err := root.Lstat(candidate); os.IsNotExist(err) {
			backupName = candidate
			break
		} else if err != nil {
			return "", fmt.Errorf("检查备份路径 %s 失败: %w", candidate, err)
		}
	}
	if backupName == "" {
		return "", fmt.Errorf("无法为 %s 生成不冲突的备份文件名", targetName)
	}

	if err := rename(targetName, backupName); err != nil {
		return "", fmt.Errorf("暂存旧程序失败: %w", err)
	}
	if err := rename(newName, targetName); err != nil {
		if rbErr := rename(backupName, targetName); rbErr != nil {
			return backupName, fmt.Errorf("写入新程序失败: %w；且回滚旧程序失败（旧程序备份保留在 %s）: %v", err, backupName, rbErr)
		}
		return "", fmt.Errorf("写入新程序失败（已回滚恢复旧程序）: %w", err)
	}
	if strings.TrimSpace(targetDir) != "" {
		savePendingBackupRecord(targetDir, backupName)
	}
	return backupName, nil
}

// CleanupStaleBackup 仅清理此前由本自更新器登记过的 Windows 专属备份文件，绝不触碰用户手工保留的 .old 文件。
func CleanupStaleBackup(exeFn func() (string, error)) {
	cfgDir, err := backupStateDirFn()
	if err != nil || strings.TrimSpace(cfgDir) == "" {
		return
	}
	cfgRoot, err := os.OpenRoot(cfgDir)
	if err != nil {
		return
	}
	defer cfgRoot.Close()

	relPath := filepath.FromSlash(pendingBackupRelPath)
	raw, _, err := safeio.ReadRootRegularFile(cfgRoot, relPath, maxPendingBackupBytes)
	if err != nil {
		return
	}
	var rec pendingBackupRecord
	if err := json.Unmarshal(raw, &rec); err != nil || rec.Dir == "" || rec.BackupName == "" {
		_ = cfgRoot.Remove(relPath)
		return
	}

	exePath, err := ResolveExecutable(exeFn)
	if err != nil {
		return
	}
	exeDir := filepath.Dir(exePath)
	exeBase := filepath.Base(exePath)
	if !safeio.SamePath(rec.Dir, exeDir) || !isOwnedBackupName(rec.BackupName, exeBase) {
		return
	}

	root, err := safeio.OpenDirectory(exeDir)
	if err != nil {
		return
	}
	defer root.Close()

	backupInfo, err := root.Lstat(rec.BackupName)
	if os.IsNotExist(err) {
		_ = cfgRoot.Remove(relPath)
		return
	}
	if err != nil || !backupInfo.Mode().IsRegular() {
		return
	}
	if exeInfo, err := root.Lstat(exeBase); err == nil && os.SameFile(exeInfo, backupInfo) {
		return
	}
	if err := root.Remove(rec.BackupName); err == nil || os.IsNotExist(err) {
		_ = cfgRoot.Remove(relPath)
	}
}
