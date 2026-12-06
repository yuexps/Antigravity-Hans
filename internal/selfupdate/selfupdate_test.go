package selfupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/safeio"
)

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestAssetName(t *testing.T) {
	tests := []struct {
		goos, goarch string
		want         string
		ok           bool
	}{
		{"windows", "amd64", "antigravity-hans-windows-amd64.exe", true},
		{"windows", "arm64", "antigravity-hans-windows-arm64.exe", true},
		{"darwin", "arm64", "antigravity-hans-macos-arm64", true},
		{"darwin", "amd64", "antigravity-hans-macos-amd64", true},
		{"linux", "amd64", "antigravity-hans-linux-amd64", true},
		{"linux", "arm64", "antigravity-hans-linux-arm64", true},
		{"freebsd", "amd64", "", false},
	}
	for _, tt := range tests {
		got, ok := AssetName(tt.goos, tt.goarch)
		if got != tt.want || ok != tt.ok {
			t.Fatalf("AssetName(%q,%q) = (%q,%v), want (%q,%v)", tt.goos, tt.goarch, got, ok, tt.want, tt.ok)
		}
	}
}

func TestCompareSemver(t *testing.T) {
	tests := []struct {
		cur, latest string
		want        int
	}{
		{"v0.5.4", "v0.5.5", -1},
		{"v0.5.5", "v0.5.5", 0},
		{"v0.5.6", "v0.5.5", 1},
		{"v0.5.5-local", "v0.5.5", -1},
		{"dev", "v0.5.5", -1},
		{"v0.5.5", "v0.5.5-rc1", 1},
	}
	for _, tt := range tests {
		if got := CompareSemver(tt.cur, tt.latest); got != tt.want {
			t.Fatalf("CompareSemver(%q,%q) = %d, want %d", tt.cur, tt.latest, got, tt.want)
		}
	}
}

func TestParseSHA256Sums(t *testing.T) {
	hash := strings.Repeat("a", 64)
	otherHash := strings.Repeat("c", 64)
	content := strings.Join([]string{
		"# comment",
		strings.Repeat("b", 64) + "  antigravity-hans-macos-arm64",
		strings.ToUpper(hash) + "  *antigravity-hans-windows-amd64.exe\r",
		hash + "  ./antigravity-hans-darwin-arm64",
		otherHash + "  sub/antigravity-hans-linux-amd64",
		otherHash + "  foo bar antigravity-hans-linux-amd64",
	}, "\n")

	got, err := ParseSHA256Sums([]byte(content), "antigravity-hans-windows-amd64.exe")
	if err != nil || got != hash {
		t.Fatalf("ParseSHA256Sums = (%q, %v), want %q", got, err, hash)
	}
	gotDotSlash, err := ParseSHA256Sums([]byte(content), "antigravity-hans-darwin-arm64")
	if err != nil || gotDotSlash != hash {
		t.Fatalf("ParseSHA256Sums ./ prefix = (%q, %v), want %q", gotDotSlash, err, hash)
	}
	// 子目录同名文件与含空格文件名绝不能匹配目标资产。
	if _, err := ParseSHA256Sums([]byte(content), "antigravity-hans-linux-amd64"); err == nil {
		t.Fatal("expected error when only subdirectory or spaced filename entries exist")
	}
	// 同一资产出现冲突摘要必须拒绝。
	conflict := hash + "  antigravity-hans-linux-amd64\n" + otherHash + "  antigravity-hans-linux-amd64\n"
	if _, err := ParseSHA256Sums([]byte(conflict), "antigravity-hans-linux-amd64"); err == nil {
		t.Fatal("expected error for conflicting duplicate checksum entries")
	}
	if _, err := ParseSHA256Sums([]byte("not-a-hash  antigravity-hans-linux-amd64\n"), "antigravity-hans-linux-amd64"); err == nil {
		t.Fatal("expected error for malformed hash")
	}
}

func TestAllowedDownloadURLValidation(t *testing.T) {
	for _, good := range []string{
		"https://github.com/yuexps/Antigravity-Hans/releases/download/v0.5.5/SHA256SUMS",
		"https://objects.githubusercontent.com/github-production-release-asset/123",
		"https://release-assets.githubusercontent.com/github-production-release-asset/456",
	} {
		if !isAllowedDownloadURL(good) {
			t.Errorf("expected allowed URL: %s", good)
		}
	}
	for _, bad := range []string{
		"http://github.com/yuexps/Antigravity-Hans/releases/download/v0.5.5/SHA256SUMS",
		"https://evil.example/antigravity-hans-linux-amd64",
		"https://user@github.com/yuexps/Antigravity-Hans/releases/download/v0.5.5/SHA256SUMS",
		"https://github.com.evil.example/asset",
	} {
		if isAllowedDownloadURL(bad) {
			t.Errorf("expected rejected URL: %s", bad)
		}
	}
}

func TestCheckUpdatable(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "antigravity-hans")
	if err := CheckUpdatable(exe, "linux", "amd64"); err != nil {
		t.Fatalf("writable dir should pass: %v", err)
	}
	if err := CheckUpdatable("/private/var/folders/xx/AppTranslocation/abc/antigravity-hans", "darwin", "arm64"); err == nil {
		t.Fatal("AppTranslocation path must be rejected")
	}
	if err := CheckUpdatable(exe, "windows", "arm64"); err != nil {
		t.Fatalf("windows/arm64 should pass: %v", err)
	}
	if err := CheckUpdatable(exe, "freebsd", "amd64"); err == nil {
		t.Fatal("unsupported arch must be rejected")
	}

	// 即使目录可写，受 macOS .app 应用包、Homebrew Cellar/Caskroom、Nix、Snap 托管的路径也必须拒绝自更新。
	managedCases := []struct {
		rel  string
		goos string
		arch string
	}{
		{filepath.Join("Hans.app", "Contents", "MacOS", "antigravity-hans"), "darwin", "arm64"},
		{filepath.Join("homebrew", "Cellar", "antigravity-hans", "0.5.5", "bin", "antigravity-hans"), "darwin", "arm64"},
		{filepath.Join("homebrew", "Cellar", "antigravity-hans", "0.5.5", "bin", "antigravity-hans"), "linux", "amd64"},
		{filepath.Join("homebrew", "Caskroom", "antigravity-hans", "0.5.5", "antigravity-hans"), "darwin", "arm64"},
		{filepath.Join("nix", "store", "abc-antigravity-hans", "bin", "antigravity-hans"), "linux", "amd64"},
		{filepath.Join("snap", "antigravity-hans", "current", "antigravity-hans"), "linux", "amd64"},
	}
	for _, tc := range managedCases {
		p := filepath.Join(dir, tc.rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("bin"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := CheckUpdatable(p, tc.goos, tc.arch); err == nil {
			t.Fatalf("writable managed install path %s (%s) must be rejected", p, tc.goos)
		}
	}
}

func TestPerformSuccessAndFailureRollback(t *testing.T) {
	newPayload := []byte("new-antigravity-hans-binary-v0.5.6")
	newHash := sha256Hex(newPayload)
	assetName, ok := AssetName(runtime.GOOS, runtime.GOARCH)
	if !ok {
		t.Skipf("unsupported test platform %s/%s", runtime.GOOS, runtime.GOARCH)
	}

	var checksumBody string
	var apiDigest string
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/latest":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"tag_name": "v0.5.6",
				"html_url": "https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6",
				"assets": []map[string]string{
					{"name": assetName, "browser_download_url": srv.URL + "/bin", "digest": apiDigest},
					{"name": "SHA256SUMS", "browser_download_url": srv.URL + "/sums"},
				},
			})
		case "/sums":
			_, _ = w.Write([]byte(checksumBody))
		case "/bin":
			_, _ = w.Write(newPayload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// 1. 完整成功路径：校验 SHA256 + buildinfo 后原子替换原程序，阶段顺序正确
	t.Setenv("APPDATA", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	dir := t.TempDir()
	exePath := filepath.Join(dir, assetName)
	oldPayload := []byte("old-antigravity-hans-binary-v0.5.5")
	if err := os.WriteFile(exePath, oldPayload, 0o755); err != nil {
		t.Fatal(err)
	}
	checksumBody = newHash + "  " + assetName + "\n"
	apiDigest = "sha256:" + newHash

	var stages []string
	res, err := Perform(context.Background(), Options{
		CurrentVersion: "v0.5.5",
		ReleaseAPIURL:  srv.URL + "/latest",
		HTTPClient:     srv.Client(),
		Executable:     func() (string, error) { return exePath, nil },
		OnStage:        func(stage, _ string) { stages = append(stages, stage) },
		verifyBinary:   func(io.ReaderAt) error { return nil },
		allowTestHosts: true,
	})
	if err != nil {
		t.Fatalf("Perform failed: %v", err)
	}
	if res.LatestVersion != "v0.5.6" || res.AlreadyUpToDate || !safeio.SamePath(res.ExecutablePath, exePath) {
		t.Fatalf("unexpected result: %+v", res)
	}
	gotBytes, err := os.ReadFile(exePath)
	if err != nil || string(gotBytes) != string(newPayload) {
		t.Fatalf("executable not replaced: got=%q err=%v", gotBytes, err)
	}
	for _, want := range []string{"downloading", "verifying", "installing"} {
		if !slices.Contains(stages, want) {
			t.Fatalf("missing stage %q in %v", want, stages)
		}
	}

	// 清理 Windows 专属旧备份并确认目录无残留备份文件
	CleanupStaleBackup(func() (string, error) { return exePath, nil })
	cleanEntries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range cleanEntries {
		if strings.HasSuffix(entry.Name(), ".old") {
			t.Fatalf("expected stale backup removed, found %s", entry.Name())
		}
	}

	// 2. 已是最新版本不重复下载替换
	resUpToDate, err := Perform(context.Background(), Options{
		CurrentVersion: "v0.5.6",
		ReleaseAPIURL:  srv.URL + "/latest",
		HTTPClient:     srv.Client(),
		Executable:     func() (string, error) { return exePath, nil },
		verifyBinary:   func(io.ReaderAt) error { return nil },
		allowTestHosts: true,
	})
	if err != nil || !resUpToDate.AlreadyUpToDate {
		t.Fatalf("expected AlreadyUpToDate, got res=%+v err=%v", resUpToDate, err)
	}

	// 3. SHA256SUMS 哈希不匹配必须中止且不破坏原文件，同时清理临时文件
	if err := os.WriteFile(exePath, oldPayload, 0o755); err != nil {
		t.Fatal(err)
	}
	checksumBody = strings.Repeat("0", 64) + "  " + assetName + "\n"
	apiDigest = ""
	if _, err := Perform(context.Background(), Options{
		CurrentVersion: "v0.5.5",
		ReleaseAPIURL:  srv.URL + "/latest",
		HTTPClient:     srv.Client(),
		Executable:     func() (string, error) { return exePath, nil },
		verifyBinary:   func(io.ReaderAt) error { return nil },
		allowTestHosts: true,
	}); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("expected SHA-256 mismatch error, got %v", err)
	}
	if cur, _ := os.ReadFile(exePath); string(cur) != string(oldPayload) {
		t.Fatal("original executable was modified on checksum mismatch")
	}

	// 4. buildinfo 校验失败必须中止且保留原文件
	checksumBody = newHash + "  " + assetName + "\n"
	if _, err := Perform(context.Background(), Options{
		CurrentVersion: "v0.5.5",
		ReleaseAPIURL:  srv.URL + "/latest",
		HTTPClient:     srv.Client(),
		Executable:     func() (string, error) { return exePath, nil },
		verifyBinary:   func(io.ReaderAt) error { return errors.New("bad module") },
		allowTestHosts: true,
	}); err == nil {
		t.Fatal("expected verifyBinary failure")
	}
	if cur, _ := os.ReadFile(exePath); string(cur) != string(oldPayload) {
		t.Fatal("original executable was modified on buildinfo failure")
	}

	// 确认失败后目录内没有残留更新临时文件
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".antigravity-hans-update-") {
			t.Fatalf("stale temp file left behind: %s", entry.Name())
		}
	}
}

func TestVerifyBinaryBuildInfoRejectsFakeFile(t *testing.T) {
	fake := filepath.Join(t.TempDir(), "fake-bin")
	if err := os.WriteFile(fake, []byte("not a go binary"), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(fake)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := verifyBinaryBuildInfoReader(f); err == nil {
		t.Fatal("fake file must fail buildinfo verification")
	}
}

func TestStandaloneAttachArgs(t *testing.T) {
	got := StandaloneAttachArgs(app.DefaultNormal(), true, true)
	want := []string{"--app", "--attach-only", "--nogui", "--trust-external-overlay", "--trust-custom-translations"}
	if !slices.Equal(got, want) {
		t.Fatalf("StandaloneAttachArgs(normal) = %v, want %v", got, want)
	}
	gotIDE := StandaloneAttachArgs(app.DefaultIDE(), false, false)
	wantIDE := []string{"--ide", "--attach-only", "--nogui"}
	if !slices.Equal(gotIDE, wantIDE) {
		t.Fatalf("StandaloneAttachArgs(ide) = %v, want %v", gotIDE, wantIDE)
	}
}
