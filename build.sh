#!/bin/bash
# Antigravity-Hans — 一键交叉编译脚本
# 生成 Windows / macOS / Linux 三平台可执行文件
# 用法: ./build.sh

set -e

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
DIST_DIR="$SCRIPT_DIR/dist"

echo "========================================="
echo "  Antigravity-Hans Go 交叉编译脚本"
echo "========================================="

# 检查 Go 是否安装
if ! command -v go &>/dev/null; then
    echo "[ERROR] 未找到 Go 编译器。请先安装 Go: https://go.dev/dl/"
    exit 1
fi

GO_VERSION=$(go version)
echo "[提示] 使用 $GO_VERSION"

# 读取版本号
VERSION=$(cat "$SCRIPT_DIR/VERSION" | tr -d '[:space:]')
echo "[提示] 版本号: $VERSION"

# 创建输出目录
mkdir -p "$DIST_DIR"

# 进入项目根目录并确保异常退出时清理临时 .syso
cd "$SCRIPT_DIR"
trap 'rm -f "$SCRIPT_DIR"/rsrc_windows_*.syso' EXIT

if command -v node &>/dev/null; then
    node tools/build-overlay.mjs --check
fi

echo ""
echo "开始编译..."
echo ""

# macOS ARM64 (Apple Silicon)
echo ">>> [1/6] macOS ARM64 (Apple Silicon)..."
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w -X main.Version=$VERSION" -o "$DIST_DIR/antigravity-hans-macos-arm64" .
echo "    ✅ $DIST_DIR/antigravity-hans-macos-arm64"

# macOS AMD64 (Intel)
echo ">>> [2/6] macOS AMD64 (Intel Mac)..."
CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="-s -w -X main.Version=$VERSION" -o "$DIST_DIR/antigravity-hans-macos-amd64" .
echo "    ✅ $DIST_DIR/antigravity-hans-macos-amd64"

# Windows AMD64（保留符号表并嵌入 PE 版本信息与 Manifest，降低杀软启发式误报）
echo ">>> [3/6] Windows AMD64..."
VER_NUM="${VERSION#v}"
VER_NUM="${VER_NUM%%[-+]*}"
go run github.com/tc-hib/go-winres@v0.3.3 make --in tools/winres.json --arch amd64 --file-version "${VER_NUM}.0" --product-version "${VER_NUM}.0" || echo "[警告] 生成 Windows PE 资源失败，将继续构建"
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-w -X main.Version=$VERSION" -o "$DIST_DIR/antigravity-hans-windows-amd64.exe" .
rm -f "$SCRIPT_DIR"/rsrc_windows_*.syso
echo "    ✅ $DIST_DIR/antigravity-hans-windows-amd64.exe"

# Windows ARM64
echo ">>> [4/6] Windows ARM64..."
go run github.com/tc-hib/go-winres@v0.3.3 make --in tools/winres.json --arch arm64 --file-version "${VER_NUM}.0" --product-version "${VER_NUM}.0" || echo "[警告] 生成 Windows PE 资源失败，将继续构建"
CGO_ENABLED=0 GOOS=windows GOARCH=arm64 go build -trimpath -ldflags="-w -X main.Version=$VERSION" -o "$DIST_DIR/antigravity-hans-windows-arm64.exe" .
rm -f "$SCRIPT_DIR"/rsrc_windows_*.syso
echo "    ✅ $DIST_DIR/antigravity-hans-windows-arm64.exe"

# Linux AMD64 (x64)
echo ">>> [5/6] Linux AMD64 (x64)..."
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w -X main.Version=$VERSION" -o "$DIST_DIR/antigravity-hans-linux-amd64" .
echo "    ✅ $DIST_DIR/antigravity-hans-linux-amd64"

# Linux ARM64
echo ">>> [6/6] Linux ARM64..."
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w -X main.Version=$VERSION" -o "$DIST_DIR/antigravity-hans-linux-arm64" .
echo "    ✅ $DIST_DIR/antigravity-hans-linux-arm64"

echo ""
echo "========================================="
echo "  编译完成！输出文件："
echo "========================================="
ls -lh "$DIST_DIR"
echo ""
echo "[提示] Windows 用户直接运行 .exe 文件"
echo "[提示] macOS 用户首次运行需授权: chmod +x antigravity-hans-macos-arm64 && ./antigravity-hans-macos-arm64"
echo "[提示] Linux 用户首次运行需授权: chmod +x antigravity-hans-linux-amd64 && ./antigravity-hans-linux-amd64"
