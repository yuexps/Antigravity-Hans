package cdp

import (
	"context"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	procnet "github.com/shirou/gopsutil/v4/net"
	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/safeio"
)

// normalAppPagePort 解析桌面版普通页面目标的本地回环端口。
// data: 闪屏页及非 page / 非回环 HTTP(S) 页面返回 false（无需端口归属校验或不是本地回环页）。
func normalAppPagePort(target Target) (int, bool) {
	if target.Type != "" && target.Type != "page" {
		return 0, false
	}
	rawURL := strings.TrimSpace(target.URL)
	if rawURL == "" || strings.HasPrefix(strings.ToLower(rawURL), "data:text/html") {
		return 0, false
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return 0, false
	}
	host := u.Hostname()
	if host != "127.0.0.1" && host != "::1" && !strings.EqualFold(host, "localhost") {
		return 0, false
	}
	if portText := u.Port(); portText != "" {
		port, err := strconv.Atoi(portText)
		if err != nil || port <= 0 || port > 65535 {
			return 0, false
		}
		return port, true
	}
	if u.Scheme == "https" {
		return 443, true
	}
	return 80, true
}

func cleanProcessExePath(raw string) string {
	cleaned := strings.TrimSpace(strings.TrimSuffix(raw, " (deleted)"))
	if cleaned == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil && resolved != "" {
		cleaned = resolved
	}
	return filepath.Clean(cleaned)
}

// normalAppInstallRoot 返回桌面版主程序所属的安装根目录（macOS 为 .app/Contents，其余平台为主程序所在目录）。
func normalAppInstallRoot(mainExe string) string {
	cleaned := cleanProcessExePath(mainExe)
	if cleaned == "" {
		return ""
	}
	dir := filepath.Dir(cleaned)
	if strings.EqualFold(filepath.Base(dir), "MacOS") &&
		strings.EqualFold(filepath.Base(filepath.Dir(dir)), "Contents") {
		return filepath.Dir(dir)
	}
	return dir
}

// pathWithinDir 判断 candidatePath 是否位于 rootDir 目录内部（防止前缀碰撞与父目录逃逸）。
func pathWithinDir(candidatePath, rootDir string) bool {
	candidate := cleanProcessExePath(candidatePath)
	root := cleanProcessExePath(rootDir)
	if candidate == "" || root == "" {
		return false
	}
	if app.IsWindows {
		candidate = strings.ToLower(candidate)
		root = strings.ToLower(root)
	}
	rel, err := filepath.Rel(root, candidate)
	if err != nil || rel == "" || rel == "." || rel == ".." {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func isCanonicalLoopbackListenIP(raw string) bool {
	ip := net.ParseIP(strings.TrimSpace(raw))
	if ip == nil {
		return false
	}
	return ip.Equal(net.IPv4(127, 0, 0, 1)) || ip.Equal(net.IPv6loopback)
}

// trustedNormalAppPageOwner 校验桌面版回环页面的监听端口是否归属于当前被调试的 Antigravity 实例自身
// （主进程或其安装目录内派生的内部服务，如 language_server），拒绝内置浏览器中打开的本地开发预览页。
func trustedNormalAppPageOwner(
	connections []procnet.ConnectionStat,
	pagePort, debugPort int,
	extraAllowedExe string,
	cfg app.Config,
	lookup func(int32) (ideAgentProcess, bool),
) bool {
	if pagePort <= 0 || debugPort <= 0 || pagePort == debugPort {
		return false
	}
	debugOwnerRoots := make(map[int32]string)
	var pageOwners []int32
	for _, conn := range connections {
		if conn.Status != "LISTEN" || !isCanonicalLoopbackListenIP(conn.Laddr.IP) || conn.Pid <= 0 {
			continue
		}
		switch int(conn.Laddr.Port) {
		case debugPort:
			p, ok := lookup(conn.Pid)
			if ok && app.IsProcessMatch(p.name, p.exe, cfg) && app.IsExpectedExecutable(p.exe, cfg) && (!app.IsMac || app.IsMacMainExe(p.exe, cfg)) {
				if root := normalAppInstallRoot(p.exe); root != "" {
					debugOwnerRoots[conn.Pid] = root
				}
			}
		case pagePort:
			pageOwners = append(pageOwners, conn.Pid)
		}
	}
	if len(debugOwnerRoots) == 0 {
		return false
	}
	for _, ownerPID := range pageOwners {
		leaf, ok := lookup(ownerPID)
		if !ok || leaf.exe == "" {
			continue
		}
		pid := ownerPID
		seen := make(map[int32]bool)
		for depth := 0; depth < 32 && pid > 0 && !seen[pid]; depth++ {
			if installRoot, matched := debugOwnerRoots[pid]; matched {
				if pathWithinDir(leaf.exe, installRoot) ||
					(extraAllowedExe != "" && safeio.SamePath(leaf.exe, extraAllowedExe)) {
					return true
				}
				break
			}
			seen[pid] = true
			p, ok := lookup(pid)
			if !ok {
				break
			}
			pid = p.parent
		}
	}
	return false
}

// isTrustedNormalAppPageContext 在注入或复核桌面版顶层回环页面前，核验目标端口归属于当前 Antigravity 进程。
func isTrustedNormalAppPageContext(parentCtx context.Context, target Target, cfg app.Config) bool {
	if cfg.IsIDE() {
		return true
	}
	rawURL := strings.TrimSpace(target.URL)
	if rawURL == "" || strings.HasPrefix(strings.ToLower(rawURL), "data:text/html") {
		return true
	}
	pagePort, ok := normalAppPagePort(target)
	if !ok {
		return false
	}
	var extraAllowedExe string
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		agyName := "agy"
		if app.IsWindows {
			agyName += ".exe"
		}
		extraAllowedExe = filepath.Join(home, ".gemini", "bin", agyName)
	}
	ctx, cancel := context.WithTimeout(parentCtx, 3*time.Second)
	defer cancel()
	connections, err := procnet.ConnectionsWithContext(ctx, "tcp")
	if err != nil {
		return false
	}
	cache := make(map[int32]ideAgentProcess)
	failed := make(map[int32]bool)
	lookup := func(pid int32) (ideAgentProcess, bool) {
		if p, ok := cache[pid]; ok {
			return p, true
		}
		if failed[pid] {
			return ideAgentProcess{}, false
		}
		p, err := goprocess.NewProcessWithContext(ctx, pid)
		if err != nil || !app.IsProcessOwnedByCurrentLinuxUser(p) {
			failed[pid] = true
			return ideAgentProcess{}, false
		}
		name, _ := p.NameWithContext(ctx)
		exe, _ := p.ExeWithContext(ctx)
		parent, _ := p.PpidWithContext(ctx)
		info := ideAgentProcess{parent: parent, name: name, exe: exe}
		cache[pid] = info
		return info, true
	}
	return trustedNormalAppPageOwner(connections, pagePort, target.DebugPort, extraAllowedExe, cfg, lookup)
}
