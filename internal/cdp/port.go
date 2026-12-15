package cdp

import (
	"context"
	"fmt"
	"net"
	"sort"
	"time"

	procnet "github.com/shirou/gopsutil/v4/net"
	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
)

const portFallbackCount = 4

// FindCDPPort 查找已经开启且归属于目标应用的调试端口。
func FindCDPPort(cfg app.Config) (int, bool) { return findCDPPort(cfg) }

// SelectFreePort 从首选端口及其备用端口中寻找一个空闲端口；都不可用时退回系统分配的端口。
func SelectFreePort(preferred int) (int, bool) { return selectFreePort(preferred) }

// candidatePorts 返回首选端口及其备用端口。
func candidatePorts(preferred int) []int {
	ports := make([]int, 0, portFallbackCount+1)
	for i := 0; i <= portFallbackCount; i++ {
		ports = append(ports, preferred+i)
	}
	return ports
}

func isPortFree(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

// findCDPPort 在候选端口与本进程监听端口中寻找已提供 CDP 服务的端口。
func findCDPPort(cfg app.Config) (int, bool) {
	return findCDPPortContext(context.Background(), cfg)
}

func findCDPPortContext(parent context.Context, cfg app.Config) (int, bool) {
	return findOwnedCDPPort(parent, cfg, 0)
}

// FindProcessCDPPort 在已核验的主进程上查找调试端口。
func FindProcessCDPPort(ctx context.Context, cfg app.Config, pid int32) (int, bool) {
	if pid <= 0 {
		return 0, false
	}
	return findOwnedCDPPort(ctx, cfg, pid)
}

func findOwnedCDPPort(parent context.Context, cfg app.Config, pid int32) (int, bool) {
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	connections, err := procnet.ConnectionsPidWithContext(ctx, "tcp", pid)
	if err != nil {
		return 0, false
	}
	owners := make(map[int]bool)
	for _, connection := range connections {
		if ctx.Err() != nil {
			return 0, false
		}
		port := int(connection.Laddr.Port)
		if connection.Status != "LISTEN" || !isLoopbackHost(connection.Laddr.IP) {
			continue
		}
		if pid != 0 {
			if connection.Pid == pid {
				owners[port] = true
			}
			continue
		}
		p, err := goprocess.NewProcess(connection.Pid)
		if err != nil || !app.IsProcessOwnedByCurrentLinuxUser(p) {
			continue
		}
		name, _ := p.Name()
		exe, _ := p.Exe()
		if app.IsProcessMatch(name, exe, cfg) && app.IsExpectedExecutable(exe, cfg) && (!app.IsMac || app.IsMacMainExe(exe, cfg)) {
			owners[port] = true
		}
	}
	var additional []int
	browserOnly := pid != 0 || cfg.Name == app.DefaultNormal().Name || cfg.IsIDE()
	if browserOnly {
		for port := range owners {
			additional = append(additional, port)
		}
		sort.Ints(additional)
	}
	return findCDPPortWithOwnerContext(ctx, cfg, browserOnly, func(port int) bool { return owners[port] }, additional...)
}

func findCDPPortWithOwner(cfg app.Config, belongsToApp func(int) bool, additional ...int) (int, bool) {
	return findCDPPortWithOwnerContext(context.Background(), cfg, !cfg.IsIDE() && cfg.Name == app.DefaultNormal().Name, belongsToApp, additional...)
}

func findCDPPortWithOwnerContext(ctx context.Context, cfg app.Config, browserOnly bool, belongsToApp func(int) bool, additional ...int) (int, bool) {
	ports := append(candidatePorts(cfg.Port), additional...)
	seen := make(map[int]bool)
	for _, port := range ports {
		if seen[port] {
			continue
		}
		seen[port] = true
		if !belongsToApp(port) {
			continue
		}
		for _, target := range checkPortContext(ctx, port) {
			if isTargetPage(target.URL, cfg.Name) {
				return port, true
			}
		}
		if browserOnly {
			if _, err := getBrowserWSURLContext(ctx, port); err == nil {
				return port, true
			}
		}
	}
	return 0, false
}

// selectFreePort 返回第一个可绑定的候选端口；候选都不可用时退回系统分配的空闲回环端口。
func selectFreePort(preferred int) (int, bool) {
	for _, port := range candidatePorts(preferred) {
		if isPortFree(port) {
			return port, true
		}
	}
	// Windows 上 Hyper-V/WinNAT 会在开机时从动态端口范围中划走若干段，
	// 候选端口可能正好落在其中：绑定失败但没有任何监听进程。此时让系统
	// 分配一个当前可用的回环端口，避免固定端口导致启动被中止。
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return preferred, false
	}
	defer ln.Close()
	if tcpAddr, ok := ln.Addr().(*net.TCPAddr); ok {
		return tcpAddr.Port, true
	}
	return preferred, false
}
