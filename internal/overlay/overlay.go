package overlay

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"antigravity-hans/internal/safeio"
	"antigravity-hans/resources"
)

// ExternalFileName 是可执行文件同目录下用于免编译更新词库的外部脚本名。
const ExternalFileName = "antigravity-hans-overlay.js"

// overlaySentinel 是汉化脚本必须包含的标记，用于挡掉同目录下同名的无关文件。
const overlaySentinel = "__antigravityZhPatchInstalled"

// maxExternalOverlaySize 是外部脚本体积上限（正常约 80KB）。
const maxExternalOverlaySize = 2 << 20

// Fingerprint 返回脚本内容的 SHA-256 前 16 位，便于核对实际注入版本。
func Fingerprint(js string) string {
	sum := sha256.Sum256([]byte(js))
	return hex.EncodeToString(sum[:])[:16]
}

// VersionPrelude 生成注入脚本的版本声明，运行期通过 window.__antigravityHansVersion 读取。
func VersionPrelude(version string) string {
	data, err := json.Marshal(version)
	if err != nil {
		data = []byte(`"dev"`)
	}
	return "if (typeof window !== 'undefined') window.__antigravityHansVersion = " + string(data) + ";\n"
}

// verifyExternalOverlay 校验外部脚本是否可以安全注入。
func verifyExternalOverlay(path string, data []byte) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	return verifyExternalOverlayInfo(info, data)
}

func verifyExternalOverlayInfo(info os.FileInfo, data []byte) error {
	if !info.Mode().IsRegular() {
		return fmt.Errorf("不是普通文件（符号链接或特殊文件）")
	}
	if info.Mode().Perm()&0o022 != 0 {
		return fmt.Errorf("同组或其他用户可写 (%#o)", info.Mode().Perm())
	}
	if err := safeio.VerifyOverlayOwner(info); err != nil {
		return err
	}
	if info.Size() > maxExternalOverlaySize || len(data) > maxExternalOverlaySize {
		return fmt.Errorf("体积超出上限 (%d 字节)", info.Size())
	}
	if !strings.Contains(string(data), overlaySentinel) {
		return fmt.Errorf("内容缺少汉化脚本标记 %q", overlaySentinel)
	}
	return nil
}

func readExternalOverlay(path string, allowExternal bool) (string, error) {
	// 同一受限目录句柄内完成目录属主核验与文件安全读取，防止父目录 TOCTOU 与符号链接替换。
	root, err := safeio.OpenDirectory(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	defer root.Close()

	data, info, err := safeio.ReadRootRegularFile(root, filepath.Base(path), maxExternalOverlaySize)
	if err != nil {
		return "", err
	}
	// 即使显式信任来源，仍保留内容体积与脚本完整性标记校验，避免损坏文件导致页面持续注入失败。
	if info.Size() > maxExternalOverlaySize || len(data) > maxExternalOverlaySize {
		return "", fmt.Errorf("体积超出上限 (%d 字节)", info.Size())
	}
	if !strings.Contains(string(data), overlaySentinel) {
		return "", fmt.Errorf("内容缺少汉化脚本标记 %q", overlaySentinel)
	}
	if !allowExternal {
		if err := verifyExternalOverlayInfo(info, data); err != nil {
			return "", err
		}
		parent, err := root.Stat(".")
		if err != nil {
			return "", err
		}
		if err := safeio.VerifyOverlayOwner(parent); err != nil {
			return "", err
		}
	}
	return string(data), nil
}

func executableDir() (string, error) {
	exePath, err := os.Executable()
	if err != nil {
		return "", err
	}
	if realPath, err := filepath.EvalSymlinks(exePath); err == nil {
		exePath = realPath
	}
	return filepath.Dir(exePath), nil
}

// LoadSource 优先从可执行文件同目录加载外部 JS，若不存在或校验不通过则回退至内嵌版本。
func LoadSource(allowExternal bool) string {
	if exeDir, err := executableDir(); err == nil {
		extPath := filepath.Join(exeDir, ExternalFileName)
		if source, err := readExternalOverlay(extPath, allowExternal); err == nil {
			if allowExternal {
				fmt.Printf("[警告] 已显式信任外部汉化脚本: %s (SHA-256 %s)\n", extPath, Fingerprint(source))
			} else {
				fmt.Printf("[提示] 使用外部汉化脚本: %s (SHA-256 %s)\n", extPath, Fingerprint(source))
			}
			return source
		} else if !os.IsNotExist(err) {
			fmt.Printf("[警告] 已忽略外部汉化脚本: %v\n       路径: %s\n", err, extPath)
		}
	}
	fmt.Printf("[提示] 使用内嵌汉化脚本 (SHA-256 %s)\n", Fingerprint(string(resources.OverlayJS)))
	return string(resources.OverlayJS)
}
