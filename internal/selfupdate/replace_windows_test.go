//go:build windows

package selfupdate

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"antigravity-hans/internal/safeio"
)

// TestHelperHoldRunningExe 仅供 TestReplaceRunningExecutableOnWindows 拉起以持有真实运行中的 Windows EXE 映像。
func TestHelperHoldRunningExe(t *testing.T) {
	if os.Getenv("AGY_HANS_TEST_HOLD_EXE") != "1" {
		return
	}
	fmt.Println("READY")
	_, _ = io.ReadAll(os.Stdin)
}

func withIsolatedBackupStateDir(t *testing.T) string {
	t.Helper()
	stateDir := t.TempDir()
	orig := backupStateDirFn
	backupStateDirFn = func() (string, error) { return stateDir, nil }
	t.Cleanup(func() { backupStateDirFn = orig })
	return stateDir
}

func TestReplaceRunningExecutableOnWindows(t *testing.T) {
	withIsolatedBackupStateDir(t)

	selfExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	const targetName = "running-hans.exe"
	targetPath := filepath.Join(dir, targetName)
	data, err := os.ReadFile(selfExe)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(targetPath, data, 0o755); err != nil {
		t.Fatal(err)
	}

	// 用户手工保留的同名 .old 备份绝不能在替换或启动清理阶段被误删。
	userManualOld := targetPath + ".old"
	if err := os.WriteFile(userManualOld, []byte("user-manual-backup"), 0o600); err != nil {
		t.Fatal(err)
	}

	cmd := exec.Command(targetPath, "-test.run=^TestHelperHoldRunningExe$")
	cmd.Env = append(os.Environ(), "AGY_HANS_TEST_HOLD_EXE=1")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Wait()
	}()

	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil || !strings.Contains(line, "READY") {
		t.Fatalf("running helper exe did not become ready: line=%q err=%v", line, err)
	}

	root, err := safeio.OpenDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	const newName = ".antigravity-hans-update-new.tmp"
	newPayload := []byte("replacement-binary-payload")
	if err := os.WriteFile(filepath.Join(dir, newName), newPayload, 0o600); err != nil {
		t.Fatal(err)
	}

	// 核心验证：子进程仍在运行 targetPath 时，Windows 受限根目录内重命名为专属备份名再移入新文件必须成功。
	backupName, err := replaceExecutableInRootWith(root, dir, newName, targetName, root.Rename)
	if err != nil {
		t.Fatalf("replaceExecutableInRoot failed on running Windows exe: %v", err)
	}
	backupPath := filepath.Join(dir, backupName)

	got, err := os.ReadFile(targetPath)
	if err != nil || string(got) != string(newPayload) {
		t.Fatalf("targetPath was not replaced with new payload: got=%q err=%v", got, err)
	}
	if _, err := os.Stat(backupPath); err != nil {
		t.Fatalf("expected running old binary preserved at %s: %v", backupName, err)
	}

	// 结束旧进程后，CleanupStaleBackup 应精准清理本次自更新登记的专属备份，同时保留用户手工 .old 文件。
	_ = stdin.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatalf("helper exe exit failed: %v", err)
	}
	CleanupStaleBackup(func() (string, error) { return targetPath, nil })
	if _, err := os.Stat(backupPath); !os.IsNotExist(err) {
		t.Fatalf("expected owned stale backup %s removed after old process exits, err=%v", backupName, err)
	}
	if gotOld, err := os.ReadFile(userManualOld); err != nil || string(gotOld) != "user-manual-backup" {
		t.Fatalf("user manual .old backup must remain untouched: got=%q err=%v", gotOld, err)
	}
}

func TestCleanupStaleBackupPreservesUnregisteredFilesOnWindows(t *testing.T) {
	withIsolatedBackupStateDir(t)

	dir := t.TempDir()
	targetPath := filepath.Join(dir, "antigravity-hans.exe")
	manualOld := targetPath + ".old"
	untrackedOwnPattern := targetPath + ".hans-update-0123456789abcdef0123456789abcdef.old"
	if err := os.WriteFile(targetPath, []byte("exe"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manualOld, []byte("manual"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(untrackedOwnPattern, []byte("untracked"), 0o600); err != nil {
		t.Fatal(err)
	}

	CleanupStaleBackup(func() (string, error) { return targetPath, nil })
	if got, err := os.ReadFile(manualOld); err != nil || string(got) != "manual" {
		t.Fatalf("manual .old should not be deleted: got=%q err=%v", got, err)
	}
	if got, err := os.ReadFile(untrackedOwnPattern); err != nil || string(got) != "untracked" {
		t.Fatalf("untracked backup file should not be deleted: got=%q err=%v", got, err)
	}
}

func TestWindowsReplaceReportsRollbackSuccessAndFailure(t *testing.T) {
	withIsolatedBackupStateDir(t)

	dir := t.TempDir()
	root, err := safeio.OpenDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	const targetName = "hans.exe"
	const newName = "hans.new"
	if err := os.WriteFile(filepath.Join(dir, targetName), []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, newName), []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}

	// 场景 1：移入新文件失败但回滚成功 -> 恢复旧文件并明确告知已回滚
	_, err = replaceExecutableInRootWith(root, dir, newName, targetName, func(oldname, newname string) error {
		if oldname == newName && newname == targetName {
			return errors.New("simulated move failure")
		}
		return root.Rename(oldname, newname)
	})
	if err == nil || !strings.Contains(err.Error(), "已回滚") {
		t.Fatalf("expected rollback-success error, got %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, targetName)); string(got) != "old" {
		t.Fatalf("expected original file restored on rollback, got %q", got)
	}

	// 场景 2：移入新文件失败且回滚也失败 -> 明确返回两个错误及专属备份名，且不登记待删除记录
	backupName, err := replaceExecutableInRootWith(root, dir, newName, targetName, func(oldname, newname string) error {
		if oldname == newName && newname == targetName {
			return errors.New("simulated move failure")
		}
		if strings.HasPrefix(oldname, targetName+backupNameInfix) && newname == targetName {
			return errors.New("simulated rollback failure")
		}
		return root.Rename(oldname, newname)
	})
	if err == nil || !strings.Contains(err.Error(), "回滚旧程序失败") || backupName == "" || !strings.Contains(err.Error(), backupName) {
		t.Fatalf("expected explicit rollback-failure error with backup name, backup=%q err=%v", backupName, err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, backupName)); string(got) != "old" {
		t.Fatalf("expected backup retained at %s, got %q", backupName, got)
	}
	// 回滚失败后启动清理绝不能误删唯一保留下来的旧程序备份。
	CleanupStaleBackup(func() (string, error) { return filepath.Join(dir, targetName), nil })
	if got, err := os.ReadFile(filepath.Join(dir, backupName)); err != nil || string(got) != "old" {
		t.Fatalf("rollback-preserved backup must not be cleaned automatically: got=%q err=%v", got, err)
	}
}
