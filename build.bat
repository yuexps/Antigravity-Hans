@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
set "DIST_DIR=%SCRIPT_DIR%dist"

echo =========================================
echo   Antigravity-Hans Go 交叉编译脚本 (Windows)
echo =========================================

where go >nul 2>nul
if errorlevel 1 (
    echo [ERROR] 未找到 Go 编译器。请先安装 Go: https://go.dev/dl/
    exit /b 1
)

for /f "delims=" %%v in ('go version') do echo [提示] 使用 %%v

if not exist "%SCRIPT_DIR%VERSION" (
    echo [ERROR] 未找到 VERSION 文件。
    exit /b 1
)
set /p VERSION=<"%SCRIPT_DIR%VERSION"
set "VERSION=%VERSION: =%"
if "%VERSION%"=="" (
    echo [ERROR] VERSION 文件为空。
    exit /b 1
)
echo [提示] 版本号: %VERSION%

if not exist "%DIST_DIR%" mkdir "%DIST_DIR%"

pushd "%SCRIPT_DIR%"
where node >nul 2>nul
if not errorlevel 1 (
    node tools\build-overlay.mjs --check
    if errorlevel 1 goto :fail
)
set "CGO_ENABLED=0"

echo.
echo 开始编译...
echo.

echo ^>^>^> [1/6] macOS ARM64 (Apple Silicon)...
set "GOOS=darwin"
set "GOARCH=arm64"
go build -trimpath -ldflags="-s -w -X main.Version=%VERSION%" -o "%DIST_DIR%\antigravity-hans-macos-arm64" .
if errorlevel 1 goto :fail

echo ^>^>^> [2/6] macOS AMD64 (Intel Mac)...
set "GOOS=darwin"
set "GOARCH=amd64"
go build -trimpath -ldflags="-s -w -X main.Version=%VERSION%" -o "%DIST_DIR%\antigravity-hans-macos-amd64" .
if errorlevel 1 goto :fail

echo ^>^>^> [3/6] Windows AMD64...
set "VER_NUM=%VERSION%"
if /i "%VER_NUM:~0,1%"=="v" set "VER_NUM=%VER_NUM:~1%"
for /f "tokens=1 delims=-+" %%a in ("%VER_NUM%") do set "VER_NUM=%%a"
set "GOOS="
set "GOARCH="
go run github.com/tc-hib/go-winres@v0.3.3 make --in tools\winres.json --arch amd64 --file-version "%VER_NUM%.0" --product-version "%VER_NUM%.0"
if errorlevel 1 echo [警告] 生成 Windows PE 资源失败，将继续构建。
set "GOOS=windows"
set "GOARCH=amd64"
go build -trimpath -ldflags="-w -X main.Version=%VERSION%" -o "%DIST_DIR%\antigravity-hans-windows-amd64.exe" .
set "WIN_BUILD_ERR=%errorlevel%"
del /q "%SCRIPT_DIR%rsrc_windows_*.syso" 2>nul
if not "%WIN_BUILD_ERR%"=="0" goto :fail

echo ^>^>^> [4/6] Windows ARM64...
set "GOOS="
set "GOARCH="
go run github.com/tc-hib/go-winres@v0.3.3 make --in tools\winres.json --arch arm64 --file-version "%VER_NUM%.0" --product-version "%VER_NUM%.0"
if errorlevel 1 echo [警告] 生成 Windows PE 资源失败，将继续构建。
set "GOOS=windows"
set "GOARCH=arm64"
go build -trimpath -ldflags="-w -X main.Version=%VERSION%" -o "%DIST_DIR%\antigravity-hans-windows-arm64.exe" .
set "WIN_BUILD_ERR=%errorlevel%"
del /q "%SCRIPT_DIR%rsrc_windows_*.syso" 2>nul
if not "%WIN_BUILD_ERR%"=="0" goto :fail

echo ^>^>^> [5/6] Linux AMD64 (x64)...
set "GOOS=linux"
set "GOARCH=amd64"
go build -trimpath -ldflags="-s -w -X main.Version=%VERSION%" -o "%DIST_DIR%\antigravity-hans-linux-amd64" .
if errorlevel 1 goto :fail

echo ^>^>^> [6/6] Linux ARM64...
set "GOOS=linux"
set "GOARCH=arm64"
go build -trimpath -ldflags="-s -w -X main.Version=%VERSION%" -o "%DIST_DIR%\antigravity-hans-linux-arm64" .
if errorlevel 1 goto :fail

popd
echo.
echo =========================================
echo   编译完成！输出目录: %DIST_DIR%
echo =========================================
exit /b 0

:fail
popd
echo [ERROR] 编译失败。
exit /b 1
