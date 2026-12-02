//go:build !windows

package selfupdate

import (
	"errors"
	"os"
	"syscall"
)

// checkInstallDirOwnership 在类 Unix 系统上拦截非当前用户所有、同组或其他用户可写的安装目录，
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
	if perm&0o022 != 0 {
		return errors.New("当前程序所在目录对同组或其他用户开放写权限，已中止自动更新，请前往发布页手动下载替换")
	}
	return nil
}
