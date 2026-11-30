package process

import (
	"fmt"
	"os"
	"path/filepath"
)

func resolveRevealTarget(targetPath string) (string, error) {
	if targetPath == "" {
		return "", fmt.Errorf("未找到程序路径")
	}
	cleaned, err := filepath.Abs(filepath.Clean(targetPath))
	if err != nil {
		return "", fmt.Errorf("无法解析目标路径: %w", err)
	}
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		cleaned = resolved
	}
	if _, err := os.Stat(cleaned); err != nil {
		return "", fmt.Errorf("目标文件不存在: %w", err)
	}
	return cleaned, nil
}
