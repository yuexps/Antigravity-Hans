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
	scheme       string
	host         string
	port         int
	explicitPort bool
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
	portText := u.Port()
	if portText != "" {
		parsedPort, err := strconv.Atoi(portText)
		if err != nil || parsedPort <= 0 || parsedPort > 65535 {
			return normalAppEndpoint{}, false
		}
		port = parsedPort
	}
	return normalAppEndpoint{
		scheme:       strings.ToLower(u.Scheme),
		host:         host,
		port:         port,
		explicitPort: portText != "",
	}, true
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

func isSSHClientExecutable(exe string) bool {
	cleaned := cleanProcessExePath(exe)
	if cleaned == "" {
		return false
	}
	base := strings.ToLower(filepath.Base(cleaned))
	return base == "ssh" || (app.IsWindows && base == "ssh.exe")
}

func isAntigravitySSHTunnelCmdline(cmdline []string, socksPort int) bool {
	if len(cmdline) < 2 || socksPort <= 0 || socksPort > 65535 {
		return false
	}
	wantForward := "127.0.0.1:" + strconv.Itoa(socksPort)
	var hasT, hasD, hasRemoteCommandNone, hasControlMasterNo, hasControlPathNo bool
	recordOption := func(opt string) {
		switch strings.ToLower(strings.TrimSpace(opt)) {
		case "remotecommand=none":
			hasRemoteCommandNone = true
		case "controlmaster=no":
			hasControlMasterNo = true
		case "controlpath=none":
			hasControlPathNo = true
		}
	}
	args := cmdline[1:]
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			break
		}
		switch {
		case arg == "-F":
			if i+1 < len(args) {
				i++
			}
		case arg == "-T":
			hasT = true
		case arg == "-D":
			if i+1 < len(args) {
				if args[i+1] == wantForward {
					hasD = true
				}
				i++
			}
		case strings.HasPrefix(arg, "-D"):
			if strings.TrimPrefix(arg, "-D") == wantForward {
				hasD = true
			}
		case arg == "-o":
			if i+1 < len(args) {
				recordOption(args[i+1])
				i++
			}
		case strings.HasPrefix(arg, "-o"):
			recordOption(strings.TrimPrefix(arg, "-o"))
		}
	}
	return hasT && hasD && hasRemoteCommandNone && hasControlMasterNo && hasControlPathNo
}

func hasTrustedNormalAppSSHTunnel(
	connections []procnet.ConnectionStat,
	debugOwnerPID int32,
	debugPort int,
	lookup func(int32) (ideAgentProcess, bool),
) bool {
	if debugOwnerPID <= 0 {
		return false
	}
	byPort := make(map[int][]pageListener)
	for _, conn := range connections {
		if conn.Status != "LISTEN" {
			continue
		}
		port := int(conn.Laddr.Port)
		if port <= 0 || port == debugPort {
			continue
		}
		kind := classifyListenIP(conn.Laddr.IP)
		if kind == listenAddrOther {
			continue
		}
		byPort[port] = append(byPort[port], pageListener{kind: kind, pid: conn.Pid})
	}

	isDescendantOfDebugOwner := func(ownerPID int32) bool {
		if ownerPID <= 0 || ownerPID == debugOwnerPID {
			return false
		}
		pid := ownerPID
		seen := make(map[int32]bool)
		for depth := 0; depth < 32 && pid > 0 && !seen[pid]; depth++ {
			if pid == debugOwnerPID {
				return true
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

	for socksPort, listeners := range byPort {
		hasLoopbackV4 := false
		portTrusted := true
		for _, ln := range listeners {
			switch ln.kind {
			case listenAddrLoopbackV4:
				hasLoopbackV4 = true
				if ln.pid <= 0 || !isDescendantOfDebugOwner(ln.pid) {
					portTrusted = false
					break
				}
				leaf, ok := lookup(ln.pid)
				if !ok || !isSSHClientExecutable(leaf.exe) || !isAntigravitySSHTunnelCmdline(leaf.cmdline, socksPort) {
					portTrusted = false
				}
			case listenAddrWildcardV4, listenAddrWildcardV6:
				portTrusted = false
			}
			if !portTrusted {
				break
			}
		}
		if hasLoopbackV4 && portTrusted {
			return true
		}
	}
	return false
}

// wslProcessCandidate 保存进程快照中的 PID 与名称，供预筛 WSL 启动器时避免逐个读取 exe 与命令行。
type wslProcessCandidate struct {
	pid  int32
	name string
}

type wslTrustOptions struct {
	enabled       bool
	roots         []string
	listProcesses func() []wslProcessCandidate
}

func defaultWSLTrustOptions(ctx context.Context) wslTrustOptions {
	if !app.IsWindows {
		return wslTrustOptions{}
	}
	systemRoot := strings.TrimSpace(os.Getenv("SystemRoot"))
	if systemRoot == "" {
		systemRoot = `C:\Windows`
	}
	programFiles := strings.TrimSpace(os.Getenv("ProgramFiles"))
	if programFiles == "" {
		programFiles = `C:\Program Files`
	}
	roots := []string{
		filepath.Join(systemRoot, "System32"),
		filepath.Join(systemRoot, "System32", "lxss"),
		filepath.Join(programFiles, "WSL"),
		filepath.Join(programFiles, "WindowsApps"),
	}
	if localAppData := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); localAppData != "" {
		roots = append(roots, filepath.Join(localAppData, "Microsoft", "WindowsApps"))
	}
	return wslTrustOptions{
		enabled: true,
		roots:   roots,
		listProcesses: func() []wslProcessCandidate {
			procs, err := goprocess.ProcessesWithContext(ctx)
			if err != nil {
				return nil
			}
			candidates := make([]wslProcessCandidate, 0, len(procs))
			for _, p := range procs {
				if !app.IsProcessOwnedByCurrentLinuxUser(p) {
					continue
				}
				name, _ := p.Name()
				candidates = append(candidates, wslProcessCandidate{pid: p.Pid, name: name})
			}
			return candidates
		},
	}
}

func isPathInWSLTrustRoots(exe string, roots []string, allowLocalWindowsApps bool) bool {
	cleanExe := cleanProcessExePath(exe)
	if cleanExe == "" {
		return false
	}
	for _, root := range roots {
		cleanRoot := cleanProcessExePath(root)
		if cleanRoot == "" || !pathWithinDir(cleanExe, cleanRoot) {
			continue
		}
		if strings.EqualFold(filepath.Base(cleanRoot), "WindowsApps") {
			if strings.EqualFold(filepath.Base(filepath.Dir(cleanRoot)), "Microsoft") {
				if allowLocalWindowsApps && safeio.SamePath(filepath.Dir(cleanExe), cleanRoot) {
					return true
				}
				continue
			}
			dir := filepath.Dir(cleanExe)
			for depth := 0; depth < 128 && dir != ""; depth++ {
				parent := filepath.Dir(dir)
				if parent == dir {
					break
				}
				if safeio.SamePath(parent, cleanRoot) {
					if strings.HasPrefix(strings.ToLower(filepath.Base(dir)), "microsoftcorporationii.windowssubsystemforlinux_") {
						return true
					}
					break
				}
				dir = parent
			}
			continue
		}
		return true
	}
	return false
}

func isWSLExecutable(exe string, roots []string) bool {
	cleanExe := cleanProcessExePath(exe)
	if cleanExe == "" {
		return false
	}
	if !strings.EqualFold(filepath.Base(cleanExe), "wsl.exe") {
		return false
	}
	return isPathInWSLTrustRoots(cleanExe, roots, true)
}

func isAntigravityWSLServerCmdline(cmdline []string) bool {
	if len(cmdline) < 8 {
		return false
	}
	args := cmdline[1:]
	if args[0] != "-d" || strings.TrimSpace(args[1]) == "" ||
		args[2] != "--exec" || args[3] != "sh" || args[4] != "-c" || args[6] != "sh" {
		return false
	}
	script := args[5]
	if !strings.Contains(script, "ANTIGRAVITY_VSCODE_HOST=1") ||
		!strings.Contains(script, "/.antigravity-server/bin/") ||
		!strings.Contains(script, "/language_server") {
		return false
	}
	var hasStandalone, hasOverrideIDEMatch, hasSubclientHub, hasEnableSidecars, hasExitOnStdinClose bool
	tail := args[7:]
	for i := 0; i < len(tail); i++ {
		arg := tail[i]
		switch {
		case arg == "--standalone":
			hasStandalone = true
		case arg == "--override_ide_name":
			if i+1 < len(tail) {
				if tail[i+1] == "antigravity" {
					hasOverrideIDEMatch = true
				}
				i++
			}
		case arg == "--override_ide_name=antigravity":
			hasOverrideIDEMatch = true
		case arg == "--subclient_type":
			if i+1 < len(tail) {
				if tail[i+1] == "hub" {
					hasSubclientHub = true
				}
				i++
			}
		case arg == "--subclient_type=hub":
			hasSubclientHub = true
		case arg == "--enable_sidecars":
			hasEnableSidecars = true
		case arg == "--exit_on_stdin_close":
			hasExitOnStdinClose = true
		}
	}
	return hasStandalone && hasOverrideIDEMatch && hasSubclientHub && hasEnableSidecars && hasExitOnStdinClose
}

// isWSLLauncherName 判断快照进程名是否可能是 WSL 启动器；名称缺失时保留，交由后续严格校验。
func isWSLLauncherName(name string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(name))
	return trimmed == "" || trimmed == "wsl.exe"
}

func findTrustedNormalAppWSLServers(
	debugOwnerPID int32,
	opts wslTrustOptions,
	lookup func(int32) (ideAgentProcess, bool),
) map[int32]bool {
	if !opts.enabled || debugOwnerPID <= 0 || opts.listProcesses == nil {
		return nil
	}
	isDescendantOfDebugOwner := func(ownerPID int32) bool {
		if ownerPID <= 0 || ownerPID == debugOwnerPID {
			return false
		}
		pid := ownerPID
		seen := make(map[int32]bool)
		for depth := 0; depth < 32 && pid > 0 && !seen[pid]; depth++ {
			if pid == debugOwnerPID {
				return true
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

	var matched map[int32]bool
	for _, candidate := range opts.listProcesses() {
		if candidate.pid <= 0 || candidate.pid == debugOwnerPID {
			continue
		}
		// 先用快照名称预筛，避免对每个进程执行读取 exe 与命令行等重系统调用。
		if !isWSLLauncherName(candidate.name) {
			continue
		}
		p, ok := lookup(candidate.pid)
		if !ok || !isWSLExecutable(p.exe, opts.roots) || !isAntigravityWSLServerCmdline(p.cmdline) {
			continue
		}
		if !isDescendantOfDebugOwner(candidate.pid) {
			continue
		}
		if matched == nil {
			matched = make(map[int32]bool)
		}
		matched[candidate.pid] = true
	}
	return matched
}

func isWSLRelayProcessName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "wslrelay.exe", "wslhost.exe", "wslservice.exe":
		return true
	default:
		return false
	}
}

func isWSLRelayListener(pid int32, roots []string, lookup func(int32) (ideAgentProcess, bool)) bool {
	if pid <= 0 {
		return false
	}
	p, ok := lookup(pid)
	if pid == 4 {
		return (!ok || p.exe == "") && (!ok || p.name == "" || strings.EqualFold(p.name, "System"))
	}
	if !ok {
		return false
	}
	if p.exe != "" {
		cleanExe := cleanProcessExePath(p.exe)
		return cleanExe != "" &&
			isWSLRelayProcessName(filepath.Base(cleanExe)) &&
			isPathInWSLTrustRoots(cleanExe, roots, false)
	}
	return isWSLRelayProcessName(p.name)
}

func isWSL1LanguageServerListener(pid int32, wslPIDs map[int32]bool, lookup func(int32) (ideAgentProcess, bool)) bool {
	if pid <= 0 || len(wslPIDs) == 0 {
		return false
	}
	leaf, ok := lookup(pid)
	if !ok {
		return false
	}
	base := strings.ToLower(strings.TrimSpace(leaf.name))
	if leaf.exe != "" {
		cleanExe := cleanProcessExePath(leaf.exe)
		if cleanExe == "" {
			return false
		}
		base = strings.ToLower(filepath.Base(cleanExe))
	}
	if base != "language_server" {
		return false
	}
	cur := leaf.parent
	seen := map[int32]bool{pid: true}
	for depth := 0; depth < 32 && cur > 0 && !seen[cur]; depth++ {
		if wslPIDs[cur] {
			return true
		}
		seen[cur] = true
		p, ok := lookup(cur)
		if !ok {
			break
		}
		cur = p.parent
	}
	return false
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
	return trustedNormalAppPageOwnerWith(connections, endpoint, debugPort, extraAllowedExe, cfg, lookup, wslTrustOptions{})
}

func trustedNormalAppPageOwnerWith(
	connections []procnet.ConnectionStat,
	endpoint normalAppEndpoint,
	debugPort int,
	extraAllowedExe string,
	cfg app.Config,
	lookup func(int32) (ideAgentProcess, bool),
	wslOpts wslTrustOptions,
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
		hasUntrusted := false
		for _, ln := range pageListeners {
			switch ln.kind {
			case listenAddrLoopbackV4:
				if isTrustedPID(ln.pid) {
					matched++
				} else {
					hasUntrusted = true
				}
			case listenAddrWildcardV4, listenAddrWildcardV6:
				if !isTrustedPID(ln.pid) {
					hasUntrusted = true
				}
			}
		}
		if !hasUntrusted && matched > 0 {
			return true
		}
		if !endpoint.explicitPort {
			return false
		}
		if !hasUntrusted && matched == 0 && endpoint.scheme == "https" &&
			hasTrustedNormalAppSSHTunnel(connections, debugOwnerPID, debugPort, lookup) {
			return true
		}
		if wslOpts.enabled {
			wslPIDs := findTrustedNormalAppWSLServers(debugOwnerPID, wslOpts, lookup)
			if len(wslPIDs) == 0 {
				return false
			}
			for _, ln := range pageListeners {
				if ln.kind == listenAddrLoopbackV4 || ln.kind == listenAddrWildcardV4 || ln.kind == listenAddrWildcardV6 {
					if !isTrustedPID(ln.pid) &&
						!isWSLRelayListener(ln.pid, wslOpts.roots, lookup) &&
						!isWSL1LanguageServerListener(ln.pid, wslPIDs, lookup) {
						return false
					}
				}
			}
			return true
		}
		return false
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
		cmdline, _ := p.CmdlineSliceWithContext(ctx)
		info := ideAgentProcess{parent: parent, name: name, exe: exe, cmdline: cmdline}
		cache[pid] = info
		return info, true
	}
	return trustedNormalAppPageOwnerWith(connections, endpoint, target.DebugPort, extraAllowedExe, cfg, lookup, defaultWSLTrustOptions(ctx))
}
