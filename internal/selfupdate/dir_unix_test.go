//go:build !windows

package selfupdate

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCheckUpdatableInstallDirPermissionsOnUnix(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "antigravity-hans")
	if err := os.WriteFile(exe, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		mode    os.FileMode
		wantErr bool
	}{
		{0o777, true},
		{0o757, true},
		{0o775, true},
		{0o755, false},
		{0o700, false},
	} {
		if err := os.Chmod(dir, tc.mode); err != nil {
			t.Fatal(err)
		}
		if err := CheckUpdatable(exe, "linux", "amd64"); (err != nil) != tc.wantErr {
			t.Errorf("mode %#o: CheckUpdatable error = %v, wantErr %v", tc.mode, err, tc.wantErr)
		}
	}
}
