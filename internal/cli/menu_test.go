package cli

import (
	"bufio"
	"context"
	"path/filepath"
	"strings"
	"testing"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/cdp"
)

func TestMainMenuHotRestartFailureReturnsOne(t *testing.T) {
	missingExe := filepath.Join(t.TempDir(), "missing-executable")
	runMonitor := func(_ context.Context, _ app.Config, _ string, opts cdp.RunOptions, _ *bufio.Reader) {
		opts.OnUpdateRestart(missingExe)
	}
	input := bufio.NewReader(strings.NewReader("1\n"))
	if code := runMainMenu(t.Context(), "v0.5.5", "", false, false, input, runMonitor); code != 1 {
		t.Fatalf("menu exit code = %d, want 1 after failed restart", code)
	}
}

func TestShortcutTypeLabelForOS(t *testing.T) {
	if got := shortcutTypeLabelForOS("linux"); got != "桌面/应用菜单" {
		t.Fatalf("shortcutTypeLabelForOS(linux) = %q, want 桌面/应用菜单", got)
	}
	if got := shortcutTypeLabelForOS("darwin"); got != "应用程序" {
		t.Fatalf("shortcutTypeLabelForOS(darwin) = %q, want 应用程序", got)
	}
	if got := shortcutTypeLabelForOS("windows"); got != "桌面" {
		t.Fatalf("shortcutTypeLabelForOS(windows) = %q, want 桌面", got)
	}
}
