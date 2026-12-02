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

type normalAppEndpoint struct {
	host string
	port int
}

// normalAppPageEndpoint 解析桌面版普通页面目标的本地回环主机与端口。
// data: 闪屏页及非 page / 非回环 HTTP(S) 页面返回 false（无需端口归属校验或不是本地回环页）。
func normalAppPageEndpoint(target Target) (normalAppEndpoint, bool) {
	if target.Type != "" && target.Type != "page" {
		return normalAppEndpoint{}, false
	}
	rawURL := strings.TrimSpace(target.URL)
	if rawURL == "" || strings.HasPrefix(strings.ToLower(rawURL), "data:text/html") {
		return normalAppEndpoint{}, false
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return normalAppEndpoint{}, false
	}
	host := strings.ToLower(u.Hostname())
	if host != "127.0.0.1" && host != "::1" && host != "localhost" {
		return normalAppEndpoint{}, false
	}
	port := 80
	if u.Scheme == "https" {
		port = 443
	}
	if portText := u.Port(); portText != "" {
		parsedPort, err := strconv.Atoi(portText)
		if err != nil || parsedPort <= 0 || parsedPort > 65535 {
			return normalAppEndpoint{}, false
		}
		port = parsedPort
	}
	return normalAppEndpoint{host: host, port: port}, true
}

// normalAppPageOrigin 返回桌面版普通回环页面的规范 JS location.origin，用于给持久注入脚本附加执行期源校验。
func normalAppPageOrigin(target Target) (string, bool) {
	ep, ok := normalAppPageEndpoint(target)
	if !ok {
		return "", false
	}
	u, err := url.Parse(strings.TrimSpace(target.URL))
	if err != nil {
		return "", false
	}
	host := ep.host
	if host == "::1" {
		host = "[::1]"
	}
	if (u.Scheme == "http" && ep.port == 80) || (u.Scheme == "https" && ep.port == 443) {
		return u.Scheme + "://" + host, true
	}
	return u.Scheme + "://" + host + ":" + strconv.Itoa(ep.port), true
}

// normalAppInjectionSource 为桌面版普通回环页面脚本附加执行期 origin 二次校验，防止页面导航后旧脚本在非目标源上执行。
func normalAppInjectionSource(source, origin string) string {
	return "(() => { if (location.origin !== " + strconv.Quote(origin) + ") return;\n" +
		strings.TrimSpace(source) + "\n})()"
}

// dataPageInjectionSource 为 data: 闪屏页脚本附加执行期协议校验，防止在首次注入在途导航到新页面后误修改新文档。
func dataPageInjectionSource(source string) string {
	return "(() => { if (location.protocol !== 'data:') return;\n" +
		strings.TrimSpace(source) + "\n})()"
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

// pathWithinDir 基于文件系统目录身份（os.SameFile）判断 candidatePath 是否位于 rootDir 内部，
// 防止字符串前缀碰撞、父目录逃逸以及 Windows NTFS 大小写敏感目录下的兄弟目录混淆。
func pathWithinDir(candidatePath, rootDir string) bool {
	return pathWithinDirWith(candidatePath, rootDir, os.Stat, os.SameFile)
}

func pathWithinDirWith(
	candidatePath, rootDir string,
	statFn func(string) (os.FileInfo, error),
	sameFileFn func(os.FileInfo, os.FileInfo) bool,
) bool {
	candidate := cleanProcessExePath(candidatePath)
	root := cleanProcessExePath(rootDir)
	if candidate == "" || root == "" {
		return false
	}
	rootInfo, err := statFn(root)
	if err != nil || !rootInfo.IsDir() {
		return false
	}
	candInfo, err := statFn(candidate)
	if err != nil || sameFileFn(candInfo, rootInfo) {
		return false
	}
	dir := filepath.Dir(candidate)
	for depth := 0; depth < 128 && dir != ""; depth++ {
		if dirInfo, err := statFn(dir); err == nil && sameFileFn(dirInfo, rootInfo) {
			return true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return false
}

type listenAddrKind int

const (
	listenAddrOther listenAddrKind = iota
	listenAddrLoopbackV4
	listenAddrLoopbackV6
	listenAddrWildcardV4
	listenAddrWildcardV6
)

func classifyListenIP(raw string) listenAddrKind {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "*" {
		return listenAddrWildcardV6
	}
	ip := net.ParseIP(trimmed)
	if ip == nil {
		return listenAddrOther
	}
	switch {
	case ip.Equal(net.IPv4(127, 0, 0, 1)):
		return listenAddrLoopbackV4
	case ip.Equal(net.IPv6loopback):
		return listenAddrLoopbackV6
	case ip.Equal(net.IPv4zero):
		return listenAddrWildcardV4
	case ip.Equal(net.IPv6unspecified):
		return listenAddrWildcardV6
	default:
		return listenAddrOther
	}
}

type pageListener struct {
	kind listenAddrKind
	pid  int32
}

// trustedNormalAppPageOwner 校验桌面版回环页面的监听地址族与端口归属是否属于当前被调试的 Antigravity 实例自身
// （主进程或其安装目录内派生的内部服务，如 language_server），拒绝内置浏览器中打开的本地开发预览页、跨地址族碰撞与通配监听冲突。
func trustedNormalAppPageOwner(
	connections []procnet.ConnectionStat,
	endpoint normalAppEndpoint,
	debugPort int,
	extraAllowedExe string,
	cfg app.Config,
	lookup func(int32) (ideAgentProcess, bool),
) bool {
	if endpoint.port <= 0 || debugPort <= 0 || endpoint.port == debugPort {
		return false
	}
	host := strings.ToLower(endpoint.host)
	if host != "127.0.0.1" && host != "::1" && host != "localhost" {
		return false
	}
	var debugListeners []pageListener
	var pageListeners []pageListener
	for _, conn := range connections {
		if conn.Status != "LISTEN" {
			continue
		}
		kind := classifyListenIP(conn.Laddr.IP)
		if kind == listenAddrOther {
			continue
		}
		switch int(conn.Laddr.Port) {
		case debugPort:
			// CDP 传输固定连接 127.0.0.1:<debugPort>，收集所有可能承接 IPv4 回环调试连接的监听项，
			// 排除同号端口上不相关的 ::1 监听；若存在多个不同属主或未知属主的冲突监听则拒绝授权。
			if kind == listenAddrLoopbackV4 || kind == listenAddrWildcardV4 || kind == listenAddrWildcardV6 {
				debugListeners = append(debugListeners, pageListener{kind: kind, pid: conn.Pid})
			}
		case endpoint.port:
			pageListeners = append(pageListeners, pageListener{kind: kind, pid: conn.Pid})
		}
	}

	var debugOwnerPID int32
	var debugInstallRoot string
	hasCanonicalDebugV4 := false
	for _, ln := range debugListeners {
		if ln.pid <= 0 {
			return false
		}
		p, ok := lookup(ln.pid)
		if !ok || !app.IsProcessMatch(p.name, p.exe, cfg) || !app.IsExpectedExecutable(p.exe, cfg) || (app.IsMac && !app.IsMacMainExe(p.exe, cfg)) {
			return false
		}
		root := normalAppInstallRoot(p.exe)
		if root == "" {
			return false
		}
		if debugOwnerPID != 0 && debugOwnerPID != ln.pid {
			return false
		}
		debugOwnerPID = ln.pid
		debugInstallRoot = root
		if ln.kind == listenAddrLoopbackV4 {
			hasCanonicalDebugV4 = true
		}
	}
	if !hasCanonicalDebugV4 || debugOwnerPID <= 0 || debugInstallRoot == "" {
		return false
	}

	isTrustedPID := func(ownerPID int32) bool {
		if ownerPID <= 0 {
			return false
		}
		leaf, ok := lookup(ownerPID)
		if !ok || leaf.exe == "" {
			return false
		}
		pid := ownerPID
		seen := make(map[int32]bool)
		for depth := 0; depth < 32 && pid > 0 && !seen[pid]; depth++ {
			if pid == debugOwnerPID {
				return pathWithinDir(leaf.exe, debugInstallRoot) ||
					(extraAllowedExe != "" && safeio.SamePath(leaf.exe, extraAllowedExe))
			}
			seen[pid] = true
			p, ok := lookup(pid)
			if !ok {
				break
			}
			pid = p.parent
		}
		return false
	}

	switch host {
	case "127.0.0.1":
		// 除精确 IPv4 回环外，0.0.0.0 与双栈 :: 通配监听同样可能承接或干扰 127.0.0.1 连接；
		// 仅与 127.0.0.1 互不重叠的纯 ::1 监听可安全忽略。
		matched := 0
		for _, ln := range pageListeners {
			switch ln.kind {
			case listenAddrLoopbackV4:
				if !isTrustedPID(ln.pid) {
					return false
				}
				matched++
			case listenAddrWildcardV4, listenAddrWildcardV6:
				if !isTrustedPID(ln.pid) {
					return false
				}
			}
		}
		return matched > 0
	case "::1":
		// 除精确 ::1 回环外，:: 通配监听同样可能承接或干扰 ::1 连接；
		// 仅与 ::1 互不重叠的 IPv4（127.0.0.1 / 0.0.0.0）监听可安全忽略。
		matched := 0
		for _, ln := range pageListeners {
			switch ln.kind {
			case listenAddrLoopbackV6:
				if !isTrustedPID(ln.pid) {
					return false
				}
				matched++
			case listenAddrWildcardV6:
				if !isTrustedPID(ln.pid) {
					return false
				}
			}
		}
		return matched > 0
	case "localhost":
		// localhost 在浏览器中可能解析到 127.0.0.1 或 ::1，且通配监听可能承接其中任一地址族；
		// 要求至少存在一个受信任的标准回环监听，且同端口不存在任何不可信的回环/通配监听。
		matchedCanonical := 0
		for _, ln := range pageListeners {
			if !isTrustedPID(ln.pid) {
				return false
			}
			if ln.kind == listenAddrLoopbackV4 || ln.kind == listenAddrLoopbackV6 {
				matchedCanonical++
			}
		}
		return matchedCanonical > 0
	default:
		return false
	}
}

// isTrustedNormalAppPageContext 在注入或复核桌面版顶层回环页面前，核验目标地址族与端口归属于当前 Antigravity 进程。
func isTrustedNormalAppPageContext(parentCtx context.Context, target Target, cfg app.Config) bool {
	if cfg.IsIDE() {
		return true
	}
	rawURL := strings.TrimSpace(target.URL)
	if rawURL == "" || strings.HasPrefix(strings.ToLower(rawURL), "data:text/html") {
		return true
	}
	endpoint, ok := normalAppPageEndpoint(target)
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
	return trustedNormalAppPageOwner(connections, endpoint, target.DebugPort, extraAllowedExe, cfg, lookup)
}
