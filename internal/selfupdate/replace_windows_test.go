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

func TestReplaceRunningExecutableOnWindows(t *testing.T) {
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

	// 核心验证：子进程仍在运行 targetPath 时，Windows 受限根目录内重命名为 .old 再移入新文件必须成功。
	if err := replaceExecutableInRoot(root, newName, targetName); err != nil {
		t.Fatalf("replaceExecutableInRoot failed on running Windows exe: %v", err)
	}

	got, err := os.ReadFile(targetPath)
	if err != nil || string(got) != string(newPayload) {
		t.Fatalf("targetPath was not replaced with new payload: got=%q err=%v", got, err)
	}
	if _, err := os.Stat(targetPath + ".old"); err != nil {
		t.Fatalf("expected running old binary preserved at .old: %v", err)
	}

	// 结束旧进程后，CleanupStaleBackup 应安全清理 .old 备份。
	_ = stdin.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatalf("helper exe exit failed: %v", err)
	}
	CleanupStaleBackup(func() (string, error) { return targetPath, nil })
	if _, err := os.Stat(targetPath + ".old"); !os.IsNotExist(err) {
		t.Fatalf("expected stale .old removed after old process exits, err=%v", err)
	}
}

func TestWindowsReplaceReportsRollbackSuccessAndFailure(t *testing.T) {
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
	err = replaceExecutableInRootWith(root, newName, targetName, func(oldname, newname string) error {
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

	// 场景 2：移入新文件失败且回滚也失败 -> 明确返回两个错误及 .old 备份位置
	err = replaceExecutableInRootWith(root, newName, targetName, func(oldname, newname string) error {
		if oldname == newName && newname == targetName {
			return errors.New("simulated move failure")
		}
		if oldname == targetName+".old" && newname == targetName {
			return errors.New("simulated rollback failure")
		}
		return root.Rename(oldname, newname)
	})
	if err == nil || !strings.Contains(err.Error(), "回滚旧程序失败") || !strings.Contains(err.Error(), targetName+".old") {
		t.Fatalf("expected explicit rollback-failure error with backup name, got %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, targetName+".old")); string(got) != "old" {
		t.Fatalf("expected backup retained at .old, got %q", got)
	}
}
