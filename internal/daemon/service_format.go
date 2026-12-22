package daemon

import (
	"encoding/xml"
	"fmt"
	"slices"
	"strings"
)

const (
	// LaunchAgentLabel 为 macOS launchd 守护服务标识。
	LaunchAgentLabel = launchAgentLabel
	launchAgentLabel = "com.antigravity.hans.daemon"
	launchAgentLog   = "Library/Logs/antigravity-hans.log"
	systemdUnitName  = "antigravity-hans.service"
)

// BuildLaunchAgentPlist 生成当前用户的 launchd 服务配置。
func BuildLaunchAgentPlist(exePath string, args []string, logPath string) ([]byte, error) {
	var out strings.Builder
	out.WriteString(xml.Header)
	out.WriteString(`<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>`)
	out.WriteString(launchAgentLabel)
	out.WriteString(`</string>
  <key>ProgramArguments</key>
  <array>
`)
	for _, arg := range append([]string{exePath}, args...) {
		if err := writePlistString(&out, "    ", arg); err != nil {
			return nil, err
		}
	}
	out.WriteString(`  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
`)
	if slices.Contains(args, "--no-tray") {
		out.WriteString("  <key>ProcessType</key><string>Background</string>\n")
	} else {
		out.WriteString("  <key>ProcessType</key><string>Interactive</string>\n")
		out.WriteString("  <key>LimitLoadToSessionType</key><string>Aqua</string>\n")
	}
	for _, key := range []string{"StandardOutPath", "StandardErrorPath"} {
		fmt.Fprintf(&out, "  <key>%s</key>\n", key)
		if err := writePlistString(&out, "  ", logPath); err != nil {
			return nil, err
		}
	}
	out.WriteString("</dict>\n</plist>\n")
	return []byte(out.String()), nil
}

func writePlistString(out *strings.Builder, indent, value string) error {
	out.WriteString(indent)
	out.WriteString("<string>")
	if err := xml.EscapeText(out, []byte(value)); err != nil {
		return err
	}
	out.WriteString("</string>\n")
	return nil
}

// BuildSystemdUnit 生成当前用户的 systemd 服务配置。
func BuildSystemdUnit(exePath string, args []string) string {
	var out strings.Builder
	out.WriteString("[Unit]\nDescription=Antigravity-Hans daemon\nAfter=graphical-session.target\n\n[Service]\nType=exec\nExecStart=:")
	for i, arg := range append([]string{exePath}, args...) {
		if i > 0 {
			out.WriteByte(' ')
		}
		writeSystemdArg(&out, arg)
	}
	// 应用与监视器共享服务 cgroup，停止单元时只向监视器发信号。
	out.WriteString("\nRestart=on-failure\nRestartSec=5\nKillMode=process\n\n[Install]\nWantedBy=default.target\n")
	return out.String()
}

func writeSystemdArg(out *strings.Builder, arg string) {
	out.WriteByte('"')
	for _, ch := range arg {
		switch {
		case ch == '"' || ch == '\\':
			out.WriteByte('\\')
			out.WriteRune(ch)
		case ch == '%':
			// systemd 在引号内也会展开说明符。
			out.WriteString("%%")
		case ch < ' ' || ch == 0x7f:
			fmt.Fprintf(out, "\\x%02x", ch)
		default:
			out.WriteRune(ch)
		}
	}
	out.WriteByte('"')
}
