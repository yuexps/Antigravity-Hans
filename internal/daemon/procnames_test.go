package daemon

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 轻量枚举必须返回带 PID 的真实进程名，主进程粗筛依赖该映射。
func TestListProcessEntriesIncludesSelf(t *testing.T) {
	entries, err := listProcessEntries(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) < 2 {
		t.Fatalf("进程枚举过少: %d", len(entries))
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Base(self)
	found := false
	for _, entry := range entries {
		if entry.PID != int32(os.Getpid()) {
			continue
		}
		if !strings.EqualFold(entry.Name, want) {
			t.Fatalf("自身进程名不符: %q != %q", entry.Name, want)
		}
		found = true
	}
	if !found {
		t.Fatalf("进程枚举缺少自身进程 %s", want)
	}
}
