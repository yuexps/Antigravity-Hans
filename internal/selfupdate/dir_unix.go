//go:build !windows

package selfupdate

import (
	"errors"
	"os"
	"runtime"
	"syscall"
)

// checkInstallDirOwnership 在类 Unix 系统上拦截非当前用户所有、全局可写（如 /tmp）或跨用户共享组可写的安装目录，
// 避免同机其他账户在校验与替换之间篡改同目录临时文件。
func checkInstallDirOwnership(root *os.Root) error {
	info, err := root.Stat(".")
	if err != nil {
		return errors.New("无法检查程序所在目录权限，请前往发布页手动下载替换")
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != uint32(os.Geteuid()) {
		return errors.New("当前程序所在目录不属于当前运行用户，请前往发布页手动下载替换")
	}
	perm := info.Mode().Perm()
	if perm&0o002 != 0 {
		return errors.New("当前程序所在目录对其他用户开放写权限，已中止自动更新，请前往发布页手动下载替换")
	}
	// macOS 默认主组为本地多用户共享的 staff；Linux 仅在属组与当前主组不同时禁止组写，避免误伤 Ubuntu umask 0002 个人目录。
	if perm&0o020 != 0 && (runtime.GOOS == "darwin" || stat.Gid != uint32(os.Getegid())) {
		return errors.New("当前程序所在目录对共享用户组开放写权限，请前往发布页手动下载替换")
	}
	return nil
}
