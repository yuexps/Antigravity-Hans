package process

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// LaunchProxy 保存经过校验的固定代理。零值保留默认启动行为。
type LaunchProxy struct {
	source  string
	http    string
	https   string
	all     string
	noProxy string
}

// DetectLaunchProxy 重新读取当前代理设置，并检查各代理端口能否连接。
func DetectLaunchProxy() (LaunchProxy, error) {
	return DetectLaunchProxyContext(context.Background())
}

// DetectLaunchProxyContext 读取代理设置，并允许调用方取消连通性检查。
func DetectLaunchProxyContext(ctx context.Context) (LaunchProxy, error) {
	proxy, err := readLaunchProxy()
	if err != nil {
		return LaunchProxy{}, err
	}
	if err := proxy.checkReachableContext(ctx); err != nil {
		return LaunchProxy{}, err
	}
	return proxy, nil
}

// DetectHTTPProxyContext 返回适用于 net/http.Transport.Proxy 的代理函数。
// 若检测到可达的系统手动代理或环境变量代理则优先使用（本地回环直连），否则回退为标准环境代理/直连。
func DetectHTTPProxyContext(ctx context.Context) func(*http.Request) (*url.URL, error) {
	probeCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	proxy, err := DetectLaunchProxyContext(probeCtx)
	if err != nil {
		return http.ProxyFromEnvironment
	}
	return proxy.ProxyFunc()
}

// ProxyFunc 将已校验的代理配置转换为 http.Transport 可用的代理选择器（回环地址始终直连，环境变量代理遵循 NO_PROXY 绕过规则）。
func (p LaunchProxy) ProxyFunc() func(*http.Request) (*url.URL, error) {
	return func(req *http.Request) (*url.URL, error) {
		if req == nil || req.URL == nil {
			return nil, nil
		}
		host := req.URL.Hostname()
		if strings.EqualFold(host, "localhost") {
			return nil, nil
		}
		if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
			return nil, nil
		}
		if p.noProxy != "" && matchesNoProxy(req.URL, p.noProxy) {
			return nil, nil
		}
		var raw string
		switch strings.ToLower(req.URL.Scheme) {
		case "http":
			raw = p.http
		case "https":
			raw = p.https
		}
		if raw == "" {
			raw = p.all
		}
		if raw == "" || strings.HasPrefix(strings.ToLower(raw), "socks4://") {
			return nil, nil
		}
		return url.Parse(raw)
	}
}

func matchesNoProxy(u *url.URL, rawNoProxy string) bool {
	if u == nil {
		return false
	}
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(u.Hostname()), "."))
	if host == "" {
		return false
	}
	port := u.Port()
	if port == "" {
		switch strings.ToLower(u.Scheme) {
		case "http":
			port = "80"
		case "https":
			port = "443"
		}
	}
	hostAddr, hostErr := netip.ParseAddr(host)
	hostIsIP := hostErr == nil
	for entry := range strings.SplitSeq(rawNoProxy, ",") {
		entry = strings.ToLower(strings.TrimSpace(entry))
		if entry == "" {
			continue
		}
		if entry == "*" {
			return true
		}
		if hostIsIP {
			if prefix, err := netip.ParsePrefix(entry); err == nil {
				if prefix.Contains(hostAddr) {
					return true
				}
				continue
			}
		}
		entryHost, entryPort := entry, ""
		if h, p, err := net.SplitHostPort(entry); err == nil {
			entryHost, entryPort = h, p
		} else {
			entryHost = strings.TrimPrefix(strings.TrimSuffix(entry, "]"), "[")
		}
		if entryPort != "" && entryPort != port {
			continue
		}
		if hostIsIP {
			if addr, err := netip.ParseAddr(entryHost); err == nil {
				if addr == hostAddr {
					return true
				}
				continue
			}
		}
		domain := strings.TrimSuffix(entryHost, ".")
		if domain == "" {
			continue
		}
		if strings.HasPrefix(domain, "*.") {
			domain = domain[1:]
		}
		if !strings.HasPrefix(domain, ".") {
			if host == domain {
				return true
			}
			domain = "." + domain
		}
		if strings.HasSuffix(host, domain) {
			return true
		}
	}
	return false
}

func (p LaunchProxy) String() string {
	return p.source + "，" + p.chromiumRules()
}

func selectLaunchProxy(manual, pac string, getenv func(string) string) (LaunchProxy, error) {
	if strings.TrimSpace(manual) != "" {
		proxy, err := parseManualProxy(manual)
		if err != nil {
			return LaunchProxy{}, fmt.Errorf("Windows 系统手动代理：%w", err)
		}
		proxy.source = "Windows 系统手动代理"
		return proxy, nil
	}

	proxy := LaunchProxy{source: "代理环境变量"}
	for _, entry := range []struct {
		key string
		dst *string
	}{{"HTTP_PROXY", &proxy.http}, {"HTTPS_PROXY", &proxy.https}, {"ALL_PROXY", &proxy.all}} {
		raw := strings.TrimSpace(getenv(entry.key))
		if raw == "" {
			continue
		}
		endpoint, err := parseProxyEndpoint(raw, "http")
		if err != nil {
			return LaunchProxy{}, fmt.Errorf("%s：%w", entry.key, err)
		}
		*entry.dst = endpoint
	}
	if proxy.http != "" || proxy.https != "" || proxy.all != "" {
		if np := strings.TrimSpace(getenv("NO_PROXY")); np != "" {
			proxy.noProxy = np
		} else {
			proxy.noProxy = strings.TrimSpace(getenv("no_proxy"))
		}
		return proxy, nil
	}
	if strings.TrimSpace(pac) != "" {
		return LaunchProxy{}, errors.New("检测到 PAC 自动配置，未找到固定代理地址。请启用 Windows 手动代理或设置代理环境变量")
	}
	return LaunchProxy{}, errors.New("未找到固定代理地址。请启用 Windows 手动代理或设置代理环境变量")
}

func parseManualProxy(raw string) (LaunchProxy, error) {
	if !strings.Contains(raw, "=") {
		endpoint, err := parseProxyEndpoint(raw, "http")
		return LaunchProxy{all: endpoint}, err
	}

	var proxy LaunchProxy
	for entry := range strings.SplitSeq(raw, ";") {
		if strings.TrimSpace(entry) == "" {
			continue
		}
		key, value, _ := strings.Cut(entry, "=")
		var dst *string
		scheme := "http"
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "http":
			dst = &proxy.http
		case "https":
			dst = &proxy.https
		case "socks":
			dst, scheme = &proxy.all, "socks4"
		case "ftp":
			continue
		default:
			return LaunchProxy{}, errors.New("无法识别代理协议映射")
		}
		if *dst != "" {
			return LaunchProxy{}, errors.New("代理协议映射重复")
		}
		endpoint, err := parseProxyEndpoint(value, scheme)
		if err != nil {
			return LaunchProxy{}, err
		}
		*dst = endpoint
	}
	if proxy.http == "" && proxy.https == "" && proxy.all == "" {
		return LaunchProxy{}, errors.New("未找到 HTTP、HTTPS 或 SOCKS 代理地址")
	}
	return proxy, nil
}

func parseProxyEndpoint(raw, defaultScheme string) (string, error) {
	raw = strings.TrimSpace(raw)
	if !strings.Contains(raw, "://") {
		raw = defaultScheme + "://" + raw
	}
	endpoint, err := url.Parse(raw)
	if err != nil {
		return "", errors.New("代理地址格式无效，必须包含主机和端口")
	}
	if endpoint.User != nil {
		return "", errors.New("自动代理不支持在地址中嵌入用户名或密码")
	}
	switch endpoint.Scheme {
	case "http", "https", "socks4", "socks5":
	case "socks5h":
		endpoint.Scheme = "socks5" // Chromium 的 SOCKS5 始终由代理解析 DNS。
	default:
		return "", errors.New("代理协议不受支持")
	}
	host, portText, err := net.SplitHostPort(endpoint.Host)
	port, portErr := strconv.ParseUint(portText, 10, 16)
	if err != nil || portErr != nil || port == 0 || !validProxyHost(host) ||
		(endpoint.Path != "" && endpoint.Path != "/") || strings.ContainsAny(raw, "?#") {
		return "", errors.New("代理地址格式无效，必须包含主机和有效端口")
	}
	return endpoint.Scheme + "://" + net.JoinHostPort(host, strconv.FormatUint(port, 10)), nil
}

func validProxyHost(host string) bool {
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.Zone() == ""
	}
	return host != "" && strings.IndexFunc(host, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("._-", r))
	}) == -1
}

func (p LaunchProxy) chromiumRules() string {
	if p.http == "" && p.https == "" {
		return p.all
	}
	var rules []string
	for _, rule := range []struct{ name, endpoint string }{{"http", p.http}, {"https", p.https}, {"socks", p.all}} {
		if rule.endpoint != "" {
			rules = append(rules, rule.name+"="+rule.endpoint)
		}
	}
	return strings.Join(rules, ";")
}

func (p LaunchProxy) checkReachable() error {
	return p.checkReachableContext(context.Background())
}

func (p LaunchProxy) checkReachableContext(ctx context.Context) error {
	checked := make(map[string]bool)
	dialer := net.Dialer{Timeout: 2 * time.Second}
	for _, endpoint := range []string{p.http, p.https, p.all} {
		if endpoint == "" {
			continue
		}
		_, addr, _ := strings.Cut(endpoint, "://")
		if checked[addr] {
			continue
		}
		conn, err := dialer.DialContext(ctx, "tcp", addr)
		if err != nil {
			return fmt.Errorf("%s %s 无法连接，请检查代理程序是否运行：%w", p.source, endpoint, err)
		}
		_ = conn.Close()
		checked[addr] = true
	}
	return nil
}

func (p LaunchProxy) applyEnv(environ []string) []string {
	filtered := make([]string, 0, len(environ)+4)
	var bypass []string
	for _, kv := range environ {
		key, value, _ := strings.Cut(kv, "=")
		switch strings.ToUpper(key) {
		case "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY":
			continue
		case "NO_PROXY":
			if value = strings.TrimSpace(value); value != "" {
				bypass = append(bypass, value)
			}
		default:
			filtered = append(filtered, kv)
		}
	}
	bypass = append(bypass, "localhost", "127.0.0.1", "::1")
	httpProxy, httpsProxy := p.http, p.https
	if httpProxy == "" {
		httpProxy = p.all
	}
	if httpsProxy == "" {
		httpsProxy = p.all
	}
	return append(filtered, "HTTP_PROXY="+httpProxy, "HTTPS_PROXY="+httpsProxy, "ALL_PROXY="+p.all, "NO_PROXY="+strings.Join(bypass, ","))
}
