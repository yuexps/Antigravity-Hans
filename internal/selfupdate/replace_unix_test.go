//go:build !windows

package selfupdate

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCleanupStaleBackupIsNoOpOnUnix(t *testing.T) {
	dir := t.TempDir()
	exePath := filepath.Join(dir, "antigravity-hans")
	userBackup := exePath + ".old"
	if err := os.WriteFile(exePath, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(userBackup, []byte("user-backup"), 0o600); err != nil {
		t.Fatal(err)
	}
	CleanupStaleBackup(func() (string, error) { return exePath, nil })
	got, err := os.ReadFile(userBackup)
	if err != nil || string(got) != "user-backup" {
		t.Fatalf("CleanupStaleBackup must not delete user .old file on Unix: got=%q err=%v", got, err)
	}
}
