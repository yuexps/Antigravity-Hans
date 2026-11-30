package patch

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/safeio"
	"antigravity-hans/resources"
)

//go:embed main_hook.mjs
var mainHookScript []byte

const (
	mainHookFileName    = "antigravity-hans-main.mjs"
	swarmOverlayName    = "antigravity-hans-swarm-overlay.js"
	mainHookMarkerStart = "/* antigravity-hans-main-start */"
	mainHookMarkerEnd   = "/* antigravity-hans-main-end */"
	mainHookSnippet     = mainHookMarkerStart + "\nimport('./" + mainHookFileName + "').catch(() => {});\n" + mainHookMarkerEnd
)

// AppInstance 表示静态补丁操作的目标应用实例。
type AppInstance struct {
	Name    string
	Exe     string
	ExePath string
	Dir     string
}

// GetInstalledIDEApps 获取本机已安装的 Antigravity IDE 实例。
func GetInstalledIDEApps(cfg app.Config) []AppInstance {
	var installed []AppInstance

	rawPaths := []string{}
	for _, p := range cfg.PossiblePaths {
		if _, err := os.Stat(p); err == nil {
			rawPaths = append(rawPaths, p)
		}
	}
	if len(rawPaths) == 0 {
		for _, p := range app.GetPathsFromRegistry(cfg.Name, cfg.Exe) {
			if !slices.Contains(rawPaths, p) {
				rawPaths = append(rawPaths, p)
			}
		}
	}

	seen := make(map[string]bool)
	for _, p := range rawPaths {
		resolved := p
		if realPath, err := filepath.EvalSymlinks(p); err == nil {
			resolved = realPath
		}
		resolved = filepath.Clean(resolved)
		info, err := os.Stat(resolved)
		if err != nil || info.IsDir() || seen[resolved] {
			continue
		}
		seen[resolved] = true
		inst := AppInstance{
			Name:    fmt.Sprintf("%s (%s)", cfg.Name, resolved),
			Exe:     cfg.Exe,
			ExePath: resolved,
			Dir:     filepath.Dir(resolved),
		}
		if strings.HasSuffix(strings.ToLower(resolved), ".appimage") {
			continue
		}
		if info, err := os.Stat(getResourcesDir(inst)); err != nil || !info.IsDir() {
			continue
		}
		installed = append(installed, inst)
	}
	return installed
}

// getResourcesDir 获取资源目录路径。
func getResourcesDir(inst AppInstance) string {
	if app.IsMac {
		parent := filepath.Dir(inst.Dir) // .../Contents
		resources := filepath.Join(parent, "Resources")
		if _, err := os.Stat(resources); err == nil {
			return resources
		}
	}
	return filepath.Join(inst.Dir, "resources")
}

// Install 为指定实例安装静态汉化补丁。
func Install(cfg app.Config, inst AppInstance, overlaySource string) bool {
	fmt.Printf("\n[正在注入] 正在为 %s 注入汉化补丁...\n", inst.Name)

	pids := app.CheckProcessRunning(cfg, inst.ExePath)
	if len(pids) > 0 {
		fmt.Printf("[警告] 检测到 %s 正在运行 (PID: %v)。\n", inst.Name, pids)
		fmt.Println("[提示] 为了避免文件被占用，请先关闭该应用后重新执行本操作。")
		return false
	}

	resourcesDir := getResourcesDir(inst)
	appDir := filepath.Join(resourcesDir, "app")

	// 检测核心资源目录
	if _, err := os.Stat(filepath.Join(appDir, "package.json")); os.IsNotExist(err) {
		fmt.Println("[错误] 未找到核心资源目录 app 目录或 package.json 缺失")
		return false
	}

	workbenchDir := filepath.Join(appDir, "out", "vs", "code", "electron-browser", "workbench")
	if _, err := os.Stat(workbenchDir); os.IsNotExist(err) {
		fmt.Println("[错误] 无法识别应用架构（未找到 workbench 目录）")
		return false
	}

	// 使用独占创建的临时文件探测写权限，不能覆盖已有的用户文件。
	probe, err := os.CreateTemp(workbenchDir, ".agy-hans-write-*")
	if err != nil {
		fmt.Println("[错误] 目录写入权限不足，无法安装补丁。")
		fmt.Println(patchPermissionHint())
		return false
	}
	probeName := probe.Name()
	if err := probe.Close(); err != nil {
		_ = os.Remove(probeName)
		fmt.Printf("[错误] 关闭写入探测文件失败: %v\n", err)
		return false
	}
	if err := os.Remove(probeName); err != nil {
		fmt.Printf("[错误] 清理写入探测文件失败: %v\n", err)
		return false
	}

	outDir := filepath.Join(appDir, "out")
	htmlFiles := []string{"workbench.html", "workbench-jetski-agent.html"}
	scriptTag := `<script src="./antigravity-hans-overlay.js"></script>`

	fmt.Println("[提示] 识别为 VS Code 架构，将通过 HTML + 主进程钩子注入静态汉化补丁...")

	// 写出 overlay 与 Swarm 脚本（0644 保证普通用户启动 IDE 时可读）
	overlayDest := filepath.Join(workbenchDir, "antigravity-hans-overlay.js")
	if err := writePatchOverlay(workbenchDir, overlaySource); err != nil {
		fmt.Printf("[错误] 写入补丁文件失败: %v\n", err)
		return false
	}
	if err := writePatchFile(workbenchDir, swarmOverlayName, []byte(resources.SwarmOverlayJS)); err != nil {
		fmt.Printf("[错误] 写入 Swarm 补丁文件失败: %v\n", err)
		return false
	}
	fmt.Printf("[成功] 写出补丁源文件至: %s\n", overlayDest)

	// 幂等处理每个 HTML 文件：原文件不含注入标记时（含 IDE 升级后），必须刷新 .bak 备份防止旧版覆盖新版。
	htmlModified := false
	for _, htmlName := range htmlFiles {
		htmlPath := filepath.Join(workbenchDir, htmlName)
		if _, err := os.Stat(htmlPath); os.IsNotExist(err) {
			continue
		}
		content, err := os.ReadFile(htmlPath)
		if err != nil {
			fmt.Printf("[错误] 读取 %s 失败: %v\n", htmlName, err)
			return false
		}
		html := string(content)

		if strings.Contains(html, scriptTag) {
			fmt.Printf("[提示] %s 已经包含汉化注入标签，跳过。\n", htmlName)
			continue
		}

		bakPath := htmlPath + ".bak"
		if err := copyFile(htmlPath, bakPath); err != nil {
			fmt.Printf("[错误] 创建备份失败: %v\n", err)
			return false
		}
		fmt.Printf("[成功] 已创建备份: %s\n", bakPath)

		if strings.Contains(html, "<!-- Startup") {
			html = strings.Replace(html, "<!-- Startup", scriptTag+"\n<!-- Startup", 1)
		} else {
			html = strings.Replace(html, "</body>", scriptTag+"\n</body>", 1)
		}

		// 原子替换 HTML，避免覆盖已有的 .tmp 文件或跟随符号链接。
		if err := writePatchFile(workbenchDir, htmlName, []byte(html)); err != nil {
			fmt.Printf("[错误] 替换 %s 失败: %v\n", htmlName, err)
			return false
		}
		htmlModified = true
		fmt.Printf("[成功] 已更新 HTML 文件: %s\n", htmlName)
	}

	// 挂载 Electron 主进程跨域子帧注入模块（覆盖智能体侧边栏、Antigravity 设置与 Swarm 面板）
	mainModified, err := installMainHook(outDir)
	if err != nil {
		fmt.Printf("[错误] 挂载主进程跨域注入模块失败: %v\n", err)
		return false
	}

	// 更新 product.json 校验和（任一原文件新注入/刷新备份时同步刷新 product.json.bak）
	productJSONPath := filepath.Join(appDir, "product.json")
	if _, err := os.Stat(productJSONPath); err == nil {
		productBak := productJSONPath + ".bak"
		if _, statErr := os.Stat(productBak); os.IsNotExist(statErr) || htmlModified || mainModified {
			// 仅当 product.json 尚未有备份，或刚从原版升级刷新了核心文件时更新备份。
			if os.IsNotExist(statErr) || (htmlModified && mainModified) || (htmlModified && !fileExists(filepath.Join(outDir, "main.js"))) {
				if err := copyFile(productJSONPath, productBak); err != nil {
					fmt.Printf("[错误] 备份 product.json 失败: %v\n", err)
					return false
				}
				fmt.Printf("[成功] 已创建备份: %s\n", productBak)
			}
		}

		if htmlModified || mainModified {
			updated, err := updateProductChecksums(productJSONPath, workbenchDir, outDir, htmlFiles)
			if err != nil {
				fmt.Printf("[错误] 更新 product.json 校验和失败: %v\n", err)
				return false
			}
			if updated {
				fmt.Println("[成功] 已更新 product.json 校验和")
			} else {
				fmt.Println("[提示] product.json 无可更新的 checksums 字段，跳过校验和更新")
			}
		}
	}

	fmt.Printf("[完成] %s 静态注入完成！请启动应用查看效果。\n", inst.Name)
	return true
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// installMainHook 将主进程跨域注入模块写入 out/ 并在 out/main.js 末尾幂等挂载导入语句。
func installMainHook(outDir string) (bool, error) {
	mainJSPath := filepath.Join(outDir, "main.js")
	if _, err := os.Stat(mainJSPath); os.IsNotExist(err) {
		return false, nil
	}
	if err := writePatchFile(outDir, mainHookFileName, mainHookScript); err != nil {
		return false, err
	}
	content, err := os.ReadFile(mainJSPath)
	if err != nil {
		return false, err
	}
	src := string(content)
	if strings.Contains(src, mainHookMarkerStart) {
		return false, nil
	}
	// 原版 main.js 不含钩子标记（含 IDE 升级后），必须刷新 .bak 防止卸载时写回旧版。
	bakPath := mainJSPath + ".bak"
	if err := copyFile(mainJSPath, bakPath); err != nil {
		return false, err
	}
	fmt.Printf("[成功] 已创建备份: %s\n", bakPath)
	patched := appendMainHookSnippet(src)
	if err := writePatchFile(outDir, "main.js", []byte(patched)); err != nil {
		return false, err
	}
	fmt.Println("[成功] 已挂载主进程跨域子帧注入模块: out/main.js")
	return true, nil
}

// appendMainHookSnippet 仅在末行行首为 sourceMappingURL 注释时插在其前，避免截断代码内字符串字面量。
func appendMainHookSnippet(src string) string {
	const mapPrefix = "//# sourceMappingURL="
	trimmed := strings.TrimRight(src, " \t\r\n")
	lastNL := strings.LastIndexByte(trimmed, '\n')
	lineStart := lastNL + 1
	if strings.HasPrefix(trimmed[lineStart:], mapPrefix) {
		prefix := strings.TrimRight(src[:lineStart], "\r\n")
		return prefix + "\n" + mainHookSnippet + "\n\n" + src[lineStart:]
	}
	return strings.TrimRight(src, "\r\n") + "\n" + mainHookSnippet + "\n"
}

func stripMainHookSnippet(src string) (string, bool) {
	start := strings.Index(src, mainHookMarkerStart)
	if start < 0 {
		return src, false
	}
	end := strings.Index(src[start:], mainHookMarkerEnd)
	if end < 0 {
		return src, false
	}
	after := start + end + len(mainHookMarkerEnd)
	if after < len(src) && src[after] == '\r' {
		after++
	}
	if after < len(src) && src[after] == '\n' {
		after++
	}
	before := src[:start]
	if strings.HasSuffix(before, "\n") && strings.HasPrefix(src[after:], "\n") {
		before = before[:len(before)-1]
	}
	return before + src[after:], true
}

func uninstallMainHook(outDir string) (bool, bool) {
	restored := false
	permissionDenied := false
	root, err := safeio.OpenDirectory(outDir)
	if err != nil {
		return false, errors.Is(err, os.ErrPermission)
	}
	defer root.Close()

	if _, err := root.Lstat("main.js.bak"); err == nil {
		if err := root.Rename("main.js.bak", "main.js"); err == nil {
			fmt.Println("[成功] 已根据备份文件还原: out/main.js")
			restored = true
		} else {
			fmt.Printf("[错误] 还原 out/main.js 失败: %v\n", err)
			if errors.Is(err, os.ErrPermission) {
				permissionDenied = true
			}
		}
	} else if content, _, err := safeio.ReadRootRegularFile(root, "main.js", 64<<20); err == nil {
		if cleaned, changed := stripMainHookSnippet(string(content)); changed {
			if err := safeio.WriteRootFileAtomic(root, "main.js", []byte(cleaned), 0644); err == nil {
				fmt.Println("[成功] 已清除 out/main.js 中的主进程注入钩子")
				restored = true
			} else {
				fmt.Printf("[错误] 清理 out/main.js 失败: %v\n", err)
				if errors.Is(err, os.ErrPermission) {
					permissionDenied = true
				}
			}
		}
	}

	if _, err := root.Lstat(mainHookFileName); err == nil {
		if err := root.Remove(mainHookFileName); err == nil {
			fmt.Printf("[成功] 已删除主进程注入模块: %s\n", filepath.Join(outDir, mainHookFileName))
			restored = true
		} else {
			fmt.Printf("[错误] 删除主进程注入模块失败: %v\n", err)
			if errors.Is(err, os.ErrPermission) {
				permissionDenied = true
			}
		}
	}
	return restored, permissionDenied
}

// writePatchOverlay 原子写入汉化脚本，不跟随符号链接。
func writePatchOverlay(workbenchDir, overlaySource string) error {
	return writePatchFile(workbenchDir, "antigravity-hans-overlay.js", []byte(overlaySource))
}

func writePatchFile(workbenchDir, name string, data []byte) error {
	return writeFileAtomic(workbenchDir, name, data)
}

// writeFileAtomic 在已存在普通目录的受限根内原子写入文件，拒绝符号链接目录。
func writeFileAtomic(dir, name string, data []byte) error {
	root, err := safeio.OpenDirectory(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	return safeio.WriteRootFileAtomic(root, name, data, 0644)
}

// writeFileAtomicCreate 自动创建缺失目录后原子写入普通文件。
func writeFileAtomicCreate(dir, name string, data []byte) error {
	root, err := safeio.OpenOrCreateDirectory(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	return safeio.WriteRootFileAtomic(root, name, data, 0644)
}

// updateProductChecksums 重算 product.json 中已存在的 HTML 与 main.js 校验和并原子写回。
func updateProductChecksums(productJSONPath, workbenchDir, outDir string, htmlFiles []string) (bool, error) {
	rawJSON, err := os.ReadFile(productJSONPath)
	if err != nil {
		return false, err
	}
	var productData map[string]interface{}
	if err := json.Unmarshal(rawJSON, &productData); err != nil {
		return false, err
	}
	checksums, ok := productData["checksums"].(map[string]interface{})
	if !ok {
		return false, nil
	}
	changed := false
	updateKey := func(key, filePath string) error {
		if _, exists := checksums[key]; !exists {
			return nil
		}
		data, err := os.ReadFile(filePath)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		sum := sha256.Sum256(data)
		checksums[key] = strings.TrimRight(base64.StdEncoding.EncodeToString(sum[:]), "=")
		changed = true
		return nil
	}
	for _, htmlName := range htmlFiles {
		if err := updateKey("vs/code/electron-browser/workbench/"+htmlName, filepath.Join(workbenchDir, htmlName)); err != nil {
			return false, err
		}
	}
	if outDir != "" {
		if err := updateKey("main.js", filepath.Join(outDir, "main.js")); err != nil {
			return false, err
		}
	}
	if !changed {
		return false, nil
	}
	productData["checksums"] = checksums
	out, err := json.MarshalIndent(productData, "", "\t")
	if err != nil {
		return false, err
	}
	if err := writeFileAtomic(filepath.Dir(productJSONPath), filepath.Base(productJSONPath), out); err != nil {
		return false, err
	}
	return true, nil
}

// Uninstall 还原静态汉化补丁。
func Uninstall(cfg app.Config, inst AppInstance) bool {
	fmt.Printf("\n[正在还原] 正在为 %s 还原至原始状态...\n", inst.Name)

	pids := app.CheckProcessRunning(cfg, inst.ExePath)
	if len(pids) > 0 {
		fmt.Printf("[警告] 检测到 %s 正在运行 (PID: %v)。\n", inst.Name, pids)
		fmt.Println("[提示] 为了避免文件被占用，请先关闭该应用后重新执行本操作。")
		return false
	}

	resourcesDir := getResourcesDir(inst)
	appDir := filepath.Join(resourcesDir, "app")
	outDir := filepath.Join(appDir, "out")
	workbenchDir := filepath.Join(outDir, "vs", "code", "electron-browser", "workbench")

	restored := false
	permissionDenied := false
	htmlFiles := []string{"workbench.html", "workbench-jetski-agent.html"}

	if wbRoot, err := safeio.OpenDirectory(workbenchDir); err == nil {
		defer wbRoot.Close()
		scriptTag := `<script src="./antigravity-hans-overlay.js"></script>`
		for _, htmlName := range htmlFiles {
			bakName := htmlName + ".bak"
			if _, err := wbRoot.Lstat(bakName); err == nil {
				if err := wbRoot.Rename(bakName, htmlName); err == nil {
					fmt.Printf("[成功] 已根据备份文件还原: %s\n", htmlName)
					restored = true
				} else {
					fmt.Printf("[错误] 还原 %s 失败: %v\n", htmlName, err)
					if errors.Is(err, os.ErrPermission) {
						permissionDenied = true
					}
				}
			} else if content, _, err := safeio.ReadRootRegularFile(wbRoot, htmlName, 16<<20); err == nil {
				if strings.Contains(string(content), scriptTag) {
					html := strings.Replace(string(content), scriptTag+"\n", "", 1)
					html = strings.Replace(html, scriptTag, "", 1)
					if err := safeio.WriteRootFileAtomic(wbRoot, htmlName, []byte(html), 0644); err == nil {
						fmt.Printf("[成功] 清除了 %s 中的注入标签\n", htmlName)
						restored = true
					} else {
						fmt.Printf("[错误] 清理 %s 失败: %v\n", htmlName, err)
						if errors.Is(err, os.ErrPermission) {
							permissionDenied = true
						}
					}
				}
			}
		}

		// 删除补丁文件
		for _, scriptName := range []string{"antigravity-hans-overlay.js", swarmOverlayName} {
			if _, err := wbRoot.Lstat(scriptName); err == nil {
				if err := wbRoot.Remove(scriptName); err == nil {
					fmt.Printf("[成功] 已删除补丁文件: %s\n", filepath.Join(workbenchDir, scriptName))
					restored = true
				} else {
					fmt.Printf("[错误] 删除补丁文件失败: %v\n", err)
					if errors.Is(err, os.ErrPermission) {
						permissionDenied = true
					}
				}
			}
		}

		// 还原主进程钩子与模块
		mainRestored, mainPermDenied := uninstallMainHook(outDir)
		if mainRestored {
			restored = true
		}
		if mainPermDenied {
			permissionDenied = true
		}

		// 还原 product.json；无备份时若清理了原文件则同步重算校验和防止损坏警告
		if appRoot, err := safeio.OpenDirectory(appDir); err == nil {
			defer appRoot.Close()
			if _, err := appRoot.Lstat("product.json.bak"); err == nil {
				if err := appRoot.Rename("product.json.bak", "product.json"); err == nil {
					fmt.Println("[成功] 已根据备份文件还原: product.json")
					restored = true
				} else {
					fmt.Printf("[错误] 还原 product.json 失败: %v\n", err)
					if errors.Is(err, os.ErrPermission) {
						permissionDenied = true
					}
				}
			} else if restored {
				if updated, err := updateProductChecksums(filepath.Join(appDir, "product.json"), workbenchDir, outDir, htmlFiles); err == nil && updated {
					fmt.Println("[成功] 已重算 product.json 校验和")
				}
			}
		}
	}

	if permissionDenied {
		fmt.Println("[错误] 目录写入权限不足，无法完整还原补丁。")
		fmt.Println(patchPermissionHint())
		return false
	}

	if restored {
		fmt.Printf("[完成] %s 还原操作完毕。\n", inst.Name)
	} else {
		fmt.Println("[提示] 未检测到有效的汉化备份或文件，无需还原。")
	}
	return true
}

func patchPermissionHint() string {
	return patchPermissionHintForOS(runtime.GOOS)
}

func patchPermissionHintForOS(goos string) string {
	switch goos {
	case "darwin":
		return "       若该 .app 由安装包部署在 /Applications 且属主为 root，请用 sudo 运行本工具；\n       或者直接改用动态汉化（无需改动任何文件）。"
	case "linux":
		return "       若应用安装在 /opt 或 /usr/share 等 root 目录，请使用 sudo ./antigravity-hans --patch 运行；\n       或者直接改用动态汉化（无需改动任何文件）。"
	default:
		return "       如果应用安装在系统敏感目录（如 Program Files），请尝试“以管理员身份运行”此程序。"
	}
}

// copyFile 通过受限根原子写入复制普通文件。
func copyFile(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Dir(dst), filepath.Base(dst), data)
}
