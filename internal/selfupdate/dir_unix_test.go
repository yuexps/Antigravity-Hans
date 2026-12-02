//go:build !windows

package selfupdate

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCheckUpdatableRejectsWorldWritableDirOnUnix(t *testing.T) {
	dir := t.TempDir()
	sharedDir := filepath.Join(dir, "shared")
	if err := os.Mkdir(sharedDir, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(sharedDir, 0o777); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(sharedDir, "antigravity-hans")
	if err := os.WriteFile(exe, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := CheckUpdatable(exe, "linux", "amd64"); err == nil {
		t.Fatalf("expected world-writable dir %s to be rejected", sharedDir)
	}
}
