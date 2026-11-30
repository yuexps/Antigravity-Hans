package daemon

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestBuildDaemonArgs(t *testing.T) {
	got := BuildDaemonArgs(ServiceConfig{App: true, IDE: true, AttachOnly: true, WithProxy: true, TrustExternalOverlay: true, TrustCustomTranslations: true, NoTray: true})
	want := []string{"--daemon", "--nogui", "--app", "--ide", "--attach-only", "--with-proxy", "--trust-external-overlay", "--trust-custom-translations", "--no-tray"}
	if !slices.Equal(got, want) {
		t.Fatalf("得到 %q，期望 %q", got, want)
	}
}

func TestBuildLaunchAgentPlist(t *testing.T) {
	exe := `/a & 界面/<工具>"'`
	log := `/logs/日志 & <test>"'.log`
	args := []string{"--daemon", "--nogui", "--app", `<x>&"'`}
	data, err := BuildLaunchAgentPlist(exe, args, log)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{
		"<key>RunAtLoad</key><true/>",
		"<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
		"<key>ThrottleInterval</key><integer>5</integer>",
		"<key>ProcessType</key><string>Interactive</string>",
		"<key>LimitLoadToSessionType</key><string>Aqua</string>",
		"<key>StandardOutPath</key>", "<key>StandardErrorPath</key>", "<key>ProgramArguments</key>",
		"&amp;", "&lt;",
	} {
		if !bytes.Contains(data, []byte(field)) {
			t.Errorf("缺少 plist 字段或转义 %q", field)
		}
	}
	var got []string
	decoder := xml.NewDecoder(bytes.NewReader(data))
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if elem, ok := token.(xml.StartElement); ok && elem.Name.Local == "string" {
			var value string
			if err := decoder.DecodeElement(&value, &elem); err != nil {
				t.Fatal(err)
			}
			got = append(got, value)
		}
	}
	want := slices.Concat([]string{launchAgentLabel, exe}, args, []string{"Interactive", "Aqua", log, log})
	if !slices.Equal(got, want) {
		t.Fatalf("XML 往返不一致\n得到 %q\n期望 %q", got, want)
	}
	headless, err := BuildLaunchAgentPlist(exe, append(args, "--no-tray"), log)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(headless, []byte("<string>--no-tray</string>")) ||
		!bytes.Contains(headless, []byte("<key>ProcessType</key><string>Background</string>")) ||
		bytes.Contains(headless, []byte("LimitLoadToSessionType")) || bytes.Contains(headless, []byte("<string>Interactive</string>")) {
		t.Fatalf("无头模式应使用 Background：%s", headless)
	}
}

func TestBuildSystemdUnit(t *testing.T) {
	got := BuildSystemdUnit(`/dir with space/%name/$app`, []string{"--daemon", `work\"space`, "a\nb", ""})
	for _, line := range []string{
		"\nExecStart=:\"/dir with space/%%name/$app\" \"--daemon\" \"work\\\\\\\"space\" \"a\\x0ab\" \"\"\n",
		"\nRestart=on-failure\n", "\nRestartSec=5\n", "\nKillMode=process\n", "\nWantedBy=default.target\n",
	} {
		if !strings.Contains(got, line) {
			t.Errorf("缺少 %q\n%s", line, got)
		}
	}
}

func TestServiceFileRejectsSymlinkAndStatusDoesNotCreateDirectory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows 创建符号链接依赖开发者模式或管理员权限")
	}
	dir := t.TempDir()
	file := serviceFile{base: dir, name: filepath.Join("services", "test.service")}
	if _, err := file.read(); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("预期读到不存在: %v", err)
	}
	if _, err := os.Stat(filepath.Dir(file.path())); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("查询配置创建了服务目录")
	}
	if err := file.write([]byte("original")); err != nil {
		t.Fatal(err)
	}
	data, err := file.read()
	if err != nil || string(data) != "original" {
		t.Fatalf("服务文件读回错误: %q %v", data, err)
	}
	if err := file.remove(); err != nil {
		t.Fatal(err)
	}
	victim := filepath.Join(dir, "victim")
	if err := os.WriteFile(victim, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(victim, file.path()); err != nil {
		t.Fatal(err)
	}
	if err := file.write([]byte("replace")); err == nil {
		t.Fatal("应拒绝覆盖符号链接")
	}
	if err := file.remove(); err == nil {
		t.Fatal("应拒绝删除符号链接")
	}
	if data, err := os.ReadFile(victim); err != nil || string(data) != "keep" {
		t.Fatalf("链接目标被修改: %q %v", data, err)
	}
}
