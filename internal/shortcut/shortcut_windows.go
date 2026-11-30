//go:build windows

package shortcut

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/overlay"
)

const minHeadlessConhostBuild = 17763 // Windows 10 1809 引入 conhost --headless

// create 创建一个运行动态汉化的“原名字 中文”桌面快捷方式。
func create(cfg app.Config, options Options) error {
	// 获取当前 antigravity-hans.exe 的绝对路径
	selfExe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("无法获取当前程序路径: %v", err)
	}
	selfExeAbs, err := filepath.Abs(selfExe)
	if err != nil {
		selfExeAbs = selfExe
	}
	selfDir := filepath.Dir(selfExeAbs)

	// 计算桌面路径
	desktopDir := getDesktopPath()
	publicDesktop := getPublicDesktopPath()

	// 查找原快捷方式的可能名字
	lnkName := cfg.Name + ".lnk"
	newLnkName := shortcutName(cfg, options)

	// 待检测的原快捷方式路径
	possibleOldPaths := []string{
		filepath.Join(desktopDir, lnkName),
		filepath.Join(publicDesktop, lnkName),
		filepath.Join(os.Getenv("APPDATA"), `Microsoft\Windows\Start Menu\Programs`, lnkName),
		filepath.Join(os.Getenv("ALLUSERSPROFILE"), `Microsoft\Windows\Start Menu\Programs`, lnkName),
	}

	var foundOldLnk string
	for _, p := range possibleOldPaths {
		if _, err := os.Stat(p); err == nil {
			foundOldLnk = p
			break
		}
	}

	// 确定目标 App 的 exe 路径（用于提取图标）
	var targetExe string
	detected := app.Detect(cfg)
	if detected.Path != "" {
		targetExe = detected.Path
	} else if len(detected.AllPaths) > 0 {
		targetExe = detected.AllPaths[0]
	} else if len(cfg.PossiblePaths) > 0 {
		targetExe = cfg.PossiblePaths[0]
	}

	// 目标快捷方式的保存路径，默认放在当前用户桌面
	targetLnkPath := filepath.Join(desktopDir, newLnkName)
	arg := shortcutArguments(cfg, options)
	lnkTarget, lnkArgs := shortcutTargetAndArgs(selfExeAbs, arg, findHeadlessConhost())

	if foundOldLnk == "" && targetExe == "" {
		return fmt.Errorf("找不到 %s 的安装路径，无法创建快捷方式", cfg.Name)
	}

	// 通过环境变量传参给固定 PowerShell 脚本，避免任何路径字符引发命令注入或语法错误。
	const psScript = `
$sh = New-Object -ComObject WScript.Shell
$newLnk = $sh.CreateShortcut($env:AGY_TARGET_LNK)
$newLnk.TargetPath = $env:AGY_LNK_TARGET
$newLnk.Arguments = $env:AGY_LNK_ARGS
$newLnk.WorkingDirectory = $env:AGY_SELF_DIR
if ($env:AGY_OLD_LNK) {
    $oldLnk = $sh.CreateShortcut($env:AGY_OLD_LNK)
    $newLnk.Description = $oldLnk.Description
    if ($oldLnk.IconLocation -and $oldLnk.IconLocation -like '*.ico*') {
        $newLnk.IconLocation = $oldLnk.IconLocation
    } elseif ($oldLnk.TargetPath) {
        $newLnk.IconLocation = $oldLnk.TargetPath + ',0'
    } elseif ($env:AGY_TARGET_EXE) {
        $newLnk.IconLocation = $env:AGY_TARGET_EXE + ',0'
    }
} else {
    $newLnk.IconLocation = $env:AGY_TARGET_EXE + ',0'
}
$newLnk.Save()
`

	cmd := exec.Command(findWindowsPowerShell(), "-NoProfile", "-NonInteractive", "-Command", psScript)
	cmd.Env = append(os.Environ(),
		"AGY_OLD_LNK="+foundOldLnk,
		"AGY_TARGET_LNK="+targetLnkPath,
		"AGY_LNK_TARGET="+lnkTarget,
		"AGY_LNK_ARGS="+lnkArgs,
		"AGY_SELF_DIR="+selfDir,
		"AGY_TARGET_EXE="+targetExe,
	)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("PowerShell 快捷方式生成失败: %v, 输出: %s", err, string(output))
	}

	fmt.Printf("[成功] 已在桌面创建快捷方式: %s\n", targetLnkPath)
	return nil
}

func findWindowsPowerShell() string {
	if sysDir, err := windows.GetSystemDirectory(); err == nil && sysDir != "" {
		candidate := filepath.Join(sysDir, "WindowsPowerShell", "v1.0", "powershell.exe")
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return "powershell.exe"
}

func shortcutName(cfg app.Config, options Options) string {
	if options.WithProxy {
		return cfg.Name + " 中文（代理）.lnk"
	}
	return cfg.Name + " 中文.lnk"
}

func shortcutArguments(cfg app.Config, options Options) string {
	arg := "--app --nogui"
	if cfg.IsIDE() {
		arg = "--ide --nogui"
	}
	if options.WithProxy {
		arg += " --with-proxy"
	}
	if options.TrustCustomTranslations {
		arg += " " + overlay.TrustCustomTranslationsArg
	}
	return arg
}

// shortcutTargetAndArgs 计算桌面快捷方式的启动目标与参数，优先经 conhost.exe --headless 无窗口拉起。
func shortcutTargetAndArgs(selfExeAbs, args, conhostPath string) (string, string) {
	if conhostPath == "" {
		return selfExeAbs, args
	}
	quotedExe := quoteWindowsArg(selfExeAbs)
	if args == "" {
		return conhostPath, "--headless " + quotedExe
	}
	return conhostPath, "--headless " + quotedExe + " " + args
}

func supportsHeadlessConhost(major, build uint32) bool {
	build &= 0xffff
	return major > 10 || (major == 10 && build >= minHeadlessConhostBuild)
}

func findHeadlessConhost() string {
	major, _, build := windows.RtlGetNtVersionNumbers()
	if !supportsHeadlessConhost(major, build) {
		return ""
	}
	sysDir, err := windows.GetSystemDirectory()
	if err != nil || sysDir == "" {
		return ""
	}
	conhostPath := filepath.Join(sysDir, "conhost.exe")
	info, err := os.Stat(conhostPath)
	if err != nil || info.IsDir() {
		return ""
	}
	return conhostPath
}

func quoteWindowsArg(s string) string {
	if s == "" {
		return `""`
	}
	var b strings.Builder
	b.WriteByte('"')
	backslashes := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '\\':
			backslashes++
		case '"':
			for j := 0; j < backslashes; j++ {
				b.WriteString(`\\`)
			}
			b.WriteString(`\"`)
			backslashes = 0
		default:
			for j := 0; j < backslashes; j++ {
				b.WriteByte('\\')
			}
			backslashes = 0
			b.WriteByte(s[i])
		}
	}
	for j := 0; j < backslashes; j++ {
		b.WriteString(`\\`)
	}
	b.WriteByte('"')
	return b.String()
}

func getDesktopPath() string {
	k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders`, registry.QUERY_VALUE)
	if err == nil {
		defer k.Close()
		val, _, err := k.GetStringValue("Desktop")
		if err == nil && val != "" {
			if expanded, err := registry.ExpandString(val); err == nil {
				return expanded
			}
			return os.ExpandEnv(val)
		}
	}
	return filepath.Join(os.Getenv("USERPROFILE"), "Desktop")
}

func getPublicDesktopPath() string {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders`, registry.QUERY_VALUE)
	if err == nil {
		defer k.Close()
		val, _, err := k.GetStringValue("Common Desktop")
		if err == nil && val != "" {
			if expanded, err := registry.ExpandString(val); err == nil {
				return expanded
			}
			return os.ExpandEnv(val)
		}
	}
	return `C:\Users\Public\Desktop`
}
