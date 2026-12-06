// Package selfupdate 提供从官方 GitHub Releases 安全下载、校验并原子替换本程序的能力。
package selfupdate

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"debug/buildinfo"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
	"antigravity-hans/internal/safeio"
)

const (
	UpstreamReleasesPage = "https://github.com/yuexps/Antigravity-Hans/releases"
	UpstreamLatestAPI    = "https://api.github.com/repos/yuexps/Antigravity-Hans/releases/latest"

	checksumAssetName = "SHA256SUMS"
	expectedModule    = "antigravity-hans"

	maxReleaseAPISize = 256 << 10
	maxChecksumSize   = 64 << 10
	maxBinarySize     = 64 << 20
	maxRedirects      = 5
)

var allowedDownloadHosts = map[string]bool{
	"github.com":                            true,
	"objects.githubusercontent.com":         true,
	"release-assets.githubusercontent.com":  true,
	"github-releases.githubusercontent.com": true,
}

func isAllowedRedirectURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.User != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "api.github.com" || allowedDownloadHosts[host]
}

// ReleaseInfo 描述上游最新稳定版的发布信息与当前平台对应资产。
type ReleaseInfo struct {
	TagName      string
	ReleaseURL   string
	AssetName    string
	AssetURL     string
	AssetDigest  string
	ChecksumsURL string
}

// Options 配置一次更新检查或自更新执行的依赖，便于单测注入。
type Options struct {
	CurrentVersion string
	ReleaseAPIURL  string
	HTTPClient     *http.Client
	Executable     func() (string, error)
	GOOS           string
	GOARCH         string
	OnStage        func(stage, version string)

	// 内部测试覆写，生产调用保持零值。
	verifyBinary   func(r io.ReaderAt) error
	allowTestHosts bool
}

// Result 记录自更新结果。
type Result struct {
	LatestVersion   string
	ReleaseURL      string
	ExecutablePath  string
	AlreadyUpToDate bool
}

// AssetName 返回官方 Release 中对应平台与架构的可执行文件名。
func AssetName(goos, goarch string) (string, bool) {
	switch goos + "/" + goarch {
	case "windows/amd64":
		return "antigravity-hans-windows-amd64.exe", true
	case "windows/arm64":
		return "antigravity-hans-windows-arm64.exe", true
	case "darwin/arm64":
		return "antigravity-hans-macos-arm64", true
	case "darwin/amd64":
		return "antigravity-hans-macos-amd64", true
	case "linux/amd64":
		return "antigravity-hans-linux-amd64", true
	case "linux/arm64":
		return "antigravity-hans-linux-arm64", true
	default:
		return "", false
	}
}

// NewHTTPClient 构造兼容系统手动代理与环境变量代理的 HTTP 客户端。
func NewHTTPClient(ctx context.Context, timeout time.Duration) *http.Client {
	return newHTTPClient(ctx, timeout, false)
}

func newHTTPClient(ctx context.Context, timeout time.Duration, allowTestHosts bool) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = process.DetectHTTPProxyContext(ctx)
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errors.New("下载跳转次数过多")
			}
			if !allowTestHosts && !isAllowedRedirectURL(req.URL.String()) {
				return fmt.Errorf("拒绝跳转到非官方下载地址: %s", req.URL.Hostname())
			}
			return nil
		},
	}
}

func isAllowedDownloadURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.User != nil {
		return false
	}
	return allowedDownloadHosts[strings.ToLower(u.Hostname())]
}

// FetchLatestRelease 查询上游最新稳定版信息，并定位当前平台产物与 SHA256SUMS 链接。
func FetchLatestRelease(ctx context.Context, opts Options) (ReleaseInfo, error) {
	goos := opts.GOOS
	if goos == "" {
		goos = runtime.GOOS
	}
	goarch := opts.GOARCH
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	apiURL := strings.TrimSpace(opts.ReleaseAPIURL)
	if apiURL == "" {
		apiURL = UpstreamLatestAPI
	}
	client := opts.HTTPClient
	if client == nil {
		client = newHTTPClient(ctx, 10*time.Second, opts.allowTestHosts)
	}
	version := strings.TrimSpace(opts.CurrentVersion)
	if version == "" {
		version = "dev"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return ReleaseInfo{ReleaseURL: UpstreamReleasesPage}, fmt.Errorf("构造更新请求失败: %w", err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Antigravity-Hans/"+version)

	resp, err := client.Do(req)
	if err != nil {
		return ReleaseInfo{ReleaseURL: UpstreamReleasesPage}, fmt.Errorf("查询上游版本失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return ReleaseInfo{ReleaseURL: UpstreamReleasesPage}, fmt.Errorf("GitHub API 返回状态码 %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxReleaseAPISize+1))
	if err != nil {
		return ReleaseInfo{ReleaseURL: UpstreamReleasesPage}, fmt.Errorf("读取更新响应失败: %w", err)
	}
	if len(body) > maxReleaseAPISize {
		return ReleaseInfo{ReleaseURL: UpstreamReleasesPage}, errors.New("更新响应体积超出限制")
	}

	var payload struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
		Assets  []struct {
			Name               string `json:"name"`
			BrowserDownloadURL string `json:"browser_download_url"`
			Digest             string `json:"digest"`
		} `json:"assets"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || strings.TrimSpace(payload.TagName) == "" {
		return ReleaseInfo{ReleaseURL: UpstreamReleasesPage}, errors.New("解析上游发布信息失败")
	}

	releaseURL := strings.TrimSpace(payload.HTMLURL)
	if !strings.HasPrefix(releaseURL, "https://github.com/yuexps/Antigravity-Hans/") {
		releaseURL = UpstreamReleasesPage
	}

	wantAsset, _ := AssetName(goos, goarch)
	info := ReleaseInfo{
		TagName:    strings.TrimSpace(payload.TagName),
		ReleaseURL: releaseURL,
		AssetName:  wantAsset,
	}
	for _, asset := range payload.Assets {
		name := strings.TrimSpace(asset.Name)
		dlURL := strings.TrimSpace(asset.BrowserDownloadURL)
		if !opts.allowTestHosts && !isAllowedDownloadURL(dlURL) {
			continue
		}
		if wantAsset != "" && name == wantAsset {
			info.AssetURL = dlURL
			if hexDigest, ok := strings.CutPrefix(strings.ToLower(strings.TrimSpace(asset.Digest)), "sha256:"); ok && isValidSHA256Hex(hexDigest) {
				info.AssetDigest = hexDigest
			}
		} else if name == checksumAssetName {
			info.ChecksumsURL = dlURL
		}
	}
	return info, nil
}

// ResolveExecutable 返回当前运行二进制解析符号链接后的真实路径。
func ResolveExecutable(exeFn func() (string, error)) (string, error) {
	if exeFn == nil {
		exeFn = os.Executable
	}
	exePath, err := exeFn()
	if err != nil || strings.TrimSpace(exePath) == "" {
		return "", errors.New("无法确定当前程序路径")
	}
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil && resolved != "" {
		exePath = resolved
	}
	return filepath.Clean(exePath), nil
}

func randomTempName(prefix, suffix string) (string, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", err
	}
	return fmt.Sprintf("%s%x%s", prefix, nonce, suffix), nil
}

// checkManagedInstallPath 排除由操作系统隔离或外部包管理器/应用包托管的路径，避免破坏签名或与包管理器记录脱节。
func checkManagedInstallPath(exePath, goos string) error {
	slashed := filepath.ToSlash(filepath.Clean(exePath))
	lower := strings.ToLower(slashed)
	if strings.Contains(lower, "/apptranslocation/") {
		return errors.New("当前程序运行在 macOS 临时隔离目录中，请先移至固定文件夹后再自动更新")
	}
	if goos == "darwin" && strings.Contains(lower, ".app/contents/macos/") {
		return errors.New("当前程序位于 macOS .app 应用包内，直接替换会破坏签名，请前往发布页手动更新")
	}
	if goos != "windows" {
		if strings.Contains(lower, "/cellar/") || strings.Contains(lower, "/caskroom/") {
			return errors.New("当前程序由 Homebrew 管理，请使用 brew 升级或前往发布页查看")
		}
		if strings.Contains(lower, "/nix/store/") {
			return errors.New("当前程序位于 Nix 只读存储中，请通过 Nix 升级")
		}
		if strings.Contains(lower, "/snap/") {
			return errors.New("当前程序由 Snap 管理，请通过 Snap 升级")
		}
	}
	return nil
}

// CheckUpdatable 预检当前平台与程序路径是否支持通过受限目录句柄一键就地替换。
func CheckUpdatable(exePath, goos, goarch string) error {
	if goos == "" {
		goos = runtime.GOOS
	}
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	if _, ok := AssetName(goos, goarch); !ok {
		return errors.New("当前系统架构暂不支持一键更新，请前往发布页手动下载")
	}
	if strings.TrimSpace(exePath) == "" {
		return errors.New("无法确定当前程序路径，请前往发布页手动更新")
	}
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil && resolved != "" {
		exePath = resolved
	}
	if err := checkManagedInstallPath(exePath, goos); err != nil {
		return err
	}
	root, err := safeio.OpenDirectory(filepath.Dir(exePath))
	if err != nil {
		return errors.New("当前程序所在目录不可安全访问，请前往发布页手动下载替换")
	}
	defer root.Close()
	if err := checkInstallDirOwnership(root); err != nil {
		return err
	}
	base := filepath.Base(exePath)
	if info, err := root.Lstat(base); err == nil && !info.Mode().IsRegular() {
		return errors.New("当前程序路径不是普通文件，请前往发布页手动下载替换")
	}
	probeName, err := randomTempName(".antigravity-hans-writecheck-", ".tmp")
	if err != nil {
		return errors.New("无法生成更新校验临时文件名")
	}
	probe, err := root.OpenFile(probeName, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return errors.New("当前程序所在目录无写入权限，请前往发布页手动下载替换")
	}
	_ = probe.Close()
	_ = root.Remove(probeName)
	return nil
}

// Perform 从上游官方 Release 下载当前平台最新二进制，在受限目录句柄内完成 SHA256SUMS 与程序身份校验后原子替换本程序。
func Perform(ctx context.Context, opts Options) (Result, error) {
	goos := opts.GOOS
	if goos == "" {
		goos = runtime.GOOS
	}
	goarch := opts.GOARCH
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	notify := func(stage, version string) {
		if opts.OnStage != nil {
			opts.OnStage(stage, version)
		}
	}

	exePath, err := ResolveExecutable(opts.Executable)
	if err != nil {
		return Result{ReleaseURL: UpstreamReleasesPage}, err
	}
	if err := CheckUpdatable(exePath, goos, goarch); err != nil {
		return Result{ReleaseURL: UpstreamReleasesPage, ExecutablePath: exePath}, err
	}

	// 全程复用同一 *os.Root 受限目录句柄，避免预检、写临时文件与原子替换之间的目录 TOCTOU。
	root, err := safeio.OpenDirectory(filepath.Dir(exePath))
	if err != nil {
		return Result{ReleaseURL: UpstreamReleasesPage, ExecutablePath: exePath}, errors.New("无法安全打开程序所在目录")
	}
	defer root.Close()
	if err := checkInstallDirOwnership(root); err != nil {
		return Result{ReleaseURL: UpstreamReleasesPage, ExecutablePath: exePath}, err
	}

	exeBase := filepath.Base(exePath)
	origInfo, err := root.Lstat(exeBase)
	if err != nil || !origInfo.Mode().IsRegular() {
		return Result{ReleaseURL: UpstreamReleasesPage, ExecutablePath: exePath}, errors.New("当前程序文件不是普通文件，已中止自动更新")
	}

	notify("downloading", "")
	client := opts.HTTPClient
	if client == nil {
		client = newHTTPClient(ctx, 2*time.Minute, opts.allowTestHosts)
	}
	fetchOpts := opts
	fetchOpts.HTTPClient = client
	fetchOpts.GOOS = goos
	fetchOpts.GOARCH = goarch

	release, err := FetchLatestRelease(ctx, fetchOpts)
	if err != nil {
		return Result{ReleaseURL: release.ReleaseURL, ExecutablePath: exePath}, err
	}
	res := Result{
		LatestVersion:  release.TagName,
		ReleaseURL:     release.ReleaseURL,
		ExecutablePath: exePath,
	}
	if CompareSemver(opts.CurrentVersion, release.TagName) >= 0 {
		res.AlreadyUpToDate = true
		return res, nil
	}
	if release.AssetName == "" || release.AssetURL == "" {
		return res, errors.New("上游发布页未包含当前系统对应的安装包")
	}
	if release.ChecksumsURL == "" {
		return res, errors.New("上游发布页缺少 SHA256SUMS 校验文件，已中止自动更新")
	}

	notify("downloading", release.TagName)
	checksumData, err := downloadBytes(ctx, client, release.ChecksumsURL, opts.CurrentVersion, maxChecksumSize, opts.allowTestHosts)
	if err != nil {
		return res, fmt.Errorf("下载 SHA256SUMS 失败: %w", err)
	}
	expectedHash, err := ParseSHA256Sums(checksumData, release.AssetName)
	if err != nil {
		return res, err
	}
	if release.AssetDigest != "" && subtle.ConstantTimeCompare([]byte(expectedHash), []byte(release.AssetDigest)) != 1 {
		return res, errors.New("SHA256SUMS 与 GitHub 资产摘要不一致，已中止更新")
	}

	tmpName, err := randomTempName(".antigravity-hans-update-", ".tmp")
	if err != nil {
		return res, fmt.Errorf("生成更新临时文件名失败: %w", err)
	}
	tmpFile, err := root.OpenFile(tmpName, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return res, fmt.Errorf("创建更新临时文件失败: %w", err)
	}
	keepTmp := false
	defer func() {
		if !keepTmp {
			_ = root.Remove(tmpName)
		}
	}()

	actualHash, err := downloadToFile(ctx, client, release.AssetURL, opts.CurrentVersion, tmpFile, maxBinarySize, opts.allowTestHosts)
	var writtenInfo os.FileInfo
	if err == nil {
		writtenInfo, err = tmpFile.Stat()
	}
	if err == nil && runtime.GOOS != "windows" {
		mode := origInfo.Mode().Perm() | 0o700
		err = tmpFile.Chmod(mode)
	}
	closeErr := tmpFile.Close()
	if err != nil {
		return res, fmt.Errorf("下载新版程序失败: %w", err)
	}
	if closeErr != nil {
		return res, fmt.Errorf("写入新版程序失败: %w", closeErr)
	}

	notify("verifying", release.TagName)
	if subtle.ConstantTimeCompare([]byte(actualHash), []byte(expectedHash)) != 1 {
		return res, errors.New("下载文件 SHA-256 校验未通过，已中止更新")
	}

	// 在同一受限根目录内重新以只读无跟随方式打开并核对文件身份，直接在句柄上校验 Go buildinfo，消除 TOCTOU。
	verifyFile, err := root.OpenFile(tmpName, os.O_RDONLY|safeio.SafeReadFlags(), 0)
	if err != nil {
		return res, fmt.Errorf("校验阶段无法打开临时文件: %w", err)
	}
	openedInfo, statErr := verifyFile.Stat()
	var verifyErr error
	if statErr != nil || !openedInfo.Mode().IsRegular() || !os.SameFile(writtenInfo, openedInfo) {
		verifyErr = errors.New("校验期间临时文件身份发生变化，已中止更新")
	} else {
		verifyFn := opts.verifyBinary
		if verifyFn == nil {
			verifyFn = verifyBinaryBuildInfoReader
		}
		verifyErr = verifyFn(verifyFile)
	}
	_ = verifyFile.Close()
	if verifyErr != nil {
		return res, verifyErr
	}

	// 替换前再次确认原程序与暂存文件均未被外部替换或改为符号链接。
	currentInfo, err := root.Lstat(exeBase)
	if err != nil || !currentInfo.Mode().IsRegular() || !os.SameFile(origInfo, currentInfo) {
		return res, errors.New("更新期间原程序文件发生变化，已中止替换")
	}
	currentTmpInfo, err := root.Lstat(tmpName)
	if err != nil || !currentTmpInfo.Mode().IsRegular() || !os.SameFile(writtenInfo, currentTmpInfo) {
		return res, errors.New("替换前临时文件身份发生变化，已中止更新")
	}

	notify("installing", release.TagName)
	if err := replaceExecutableInRoot(root, filepath.Dir(exePath), tmpName, exeBase); err != nil {
		return res, err
	}
	keepTmp = true
	return res, nil
}

func downloadBytes(ctx context.Context, client *http.Client, rawURL, version string, limit int64, allowTestHosts bool) ([]byte, error) {
	if !allowTestHosts && !isAllowedDownloadURL(rawURL) {
		return nil, errors.New("拒绝非官方下载地址")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Antigravity-Hans/"+nonEmpty(version, "dev"))
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("服务器返回状态码 %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("下载内容超出体积上限")
	}
	return data, nil
}

func downloadToFile(ctx context.Context, client *http.Client, rawURL, version string, dst *os.File, limit int64, allowTestHosts bool) (string, error) {
	if !allowTestHosts && !isAllowedDownloadURL(rawURL) {
		return "", errors.New("拒绝非官方下载地址")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Antigravity-Hans/"+nonEmpty(version, "dev"))
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("服务器返回状态码 %d", resp.StatusCode)
	}
	hasher := sha256.New()
	written, err := io.Copy(io.MultiWriter(dst, hasher), io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return "", err
	}
	if written == 0 {
		return "", errors.New("下载的安装包为空")
	}
	if written > limit {
		return "", errors.New("下载的安装包超出体积上限")
	}
	if err := dst.Sync(); err != nil {
		return "", err
	}
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

// ParseSHA256Sums 从标准 SHA256SUMS 文本中提取与 assetName 精确匹配的 64 位小写十六进制摘要，
// 拒绝子目录路径、含空格误匹配与冲突重复条目。
func ParseSHA256Sums(data []byte, assetName string) (string, error) {
	if strings.TrimSpace(assetName) == "" {
		return "", errors.New("目标校验文件名为空")
	}
	scanner := bufio.NewScanner(strings.NewReader(string(data)))
	matchedSum := ""
	for scanner.Scan() {
		rawLine := strings.TrimRight(scanner.Text(), "\r\n")
		trimmed := strings.TrimLeft(rawLine, " \t")
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		sepIdx := strings.IndexAny(trimmed, " \t")
		if sepIdx <= 0 {
			continue
		}
		sum := strings.ToLower(trimmed[:sepIdx])
		rest := trimmed[sepIdx:]
		var name string
		switch {
		case strings.HasPrefix(rest, "  "):
			name = strings.TrimPrefix(rest[2:], "*")
		case strings.HasPrefix(rest, " *"):
			name = rest[2:]
		case strings.HasPrefix(rest, "\t"), strings.HasPrefix(rest, " "):
			name = strings.TrimPrefix(rest[1:], "*")
		default:
			continue
		}
		name = strings.TrimPrefix(name, "./")
		if name != assetName {
			continue
		}
		if !isValidSHA256Hex(sum) {
			return "", errors.New("SHA256SUMS 中对应条目的哈希格式无效")
		}
		if matchedSum != "" && matchedSum != sum {
			return "", fmt.Errorf("SHA256SUMS 中存在 %s 的冲突校验记录", assetName)
		}
		matchedSum = sum
	}
	if err := scanner.Err(); err != nil {
		return "", fmt.Errorf("读取 SHA256SUMS 失败: %w", err)
	}
	if matchedSum == "" {
		return "", fmt.Errorf("SHA256SUMS 中未找到 %s 的校验记录", assetName)
	}
	return matchedSum, nil
}

func isValidSHA256Hex(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func verifyBinaryBuildInfoReader(r io.ReaderAt) error {
	info, err := buildinfo.Read(r)
	if err != nil || info.Path != expectedModule {
		return errors.New("下载文件未能通过程序身份校验，已中止更新")
	}
	return nil
}

// StandaloneAttachArgs 构造单次动态监视热重启参数：保持附着现有调试端口、不重启 Antigravity。
func StandaloneAttachArgs(cfg app.Config, trustExternal, trustCustom bool) []string {
	flag := "--app"
	if cfg.IsIDE() {
		flag = "--ide"
	}
	args := []string{flag, "--attach-only", "--nogui"}
	if trustExternal {
		args = append(args, "--trust-external-overlay")
	}
	if trustCustom {
		args = append(args, "--trust-custom-translations")
	}
	return args
}

// CompareSemver 比较语义化版本号（如 v0.5.4 vs v0.5.5）；非标准版本（如 dev）视为低于正式版，预发布版低于同号正式版。
func CompareSemver(current, latest string) int {
	cParts, cPre, cOK := ParseSemver(current)
	lParts, lPre, lOK := ParseSemver(latest)
	if !cOK && !lOK {
		return 0
	}
	if !cOK {
		return -1
	}
	if !lOK {
		return 1
	}
	for i := 0; i < 3; i++ {
		if cParts[i] < lParts[i] {
			return -1
		}
		if cParts[i] > lParts[i] {
			return 1
		}
	}
	if cPre && !lPre {
		return -1
	}
	if !cPre && lPre {
		return 1
	}
	return 0
}

// ParseSemver 解析 vX.Y.Z[-prerelease] 版本号。
func ParseSemver(raw string) ([3]int, bool, bool) {
	var parts [3]int
	s := strings.TrimSpace(strings.TrimPrefix(strings.ToLower(raw), "v"))
	prerelease := false
	if idx := strings.IndexAny(s, "-+"); idx >= 0 {
		if s[idx] == '-' {
			prerelease = true
		}
		s = s[:idx]
	}
	if s == "" {
		return parts, false, false
	}
	segs := strings.Split(s, ".")
	if len(segs) < 2 || len(segs) > 3 {
		return parts, false, false
	}
	for i := 0; i < len(segs); i++ {
		n, err := strconv.Atoi(segs[i])
		if err != nil || n < 0 {
			return parts, false, false
		}
		parts[i] = n
	}
	return parts, prerelease, true
}

func nonEmpty(v, fallback string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fallback
}
