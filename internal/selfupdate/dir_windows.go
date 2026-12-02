//go:build windows

package selfupdate

import "os"

// checkInstallDirOwnership 在 Windows 上不做严格 NTFS ACL 拒绝：
// 常见用户自定义目录（如 D:\Tools\、C:\Antigravity-Hans\）默认继承 Users/Authenticated Users 写权限，
// 强制拒绝会阻断常规便携目录的一键更新；替换过程通过 *os.Root 受限目录句柄、Lstat 非符号链接校验与 SameFile 身份核对保证一致性。
func checkInstallDirOwnership(*os.Root) error { return nil }
