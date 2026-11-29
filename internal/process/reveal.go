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
	cleaned := filepath.Clean(targetPath)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		cleaned = resolved
	}
	if _, err := os.Stat(cleaned); err != nil {
		return "", fmt.Errorf("目标文件不存在: %w", err)
	}
	return cleaned, nil
}
