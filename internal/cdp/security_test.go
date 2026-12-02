package cdp

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/gorilla/websocket"
	procnet "github.com/shirou/gopsutil/v4/net"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/safeio"
	"antigravity-hans/resources"
)

func serverPort(s *httptest.Server) int { return s.Listener.Addr().(*net.TCPAddr).Port }

func TestNormalAppURLRequiresLoopbackHost(t *testing.T) {
	for _, raw := range []string{"https://localhost.example.invalid/", "https://example.invalid/?next=http://localhost:3000", "file:///tmp/localhost.html", "https://127.0.0.1@example.invalid/"} {
		if isTargetPage(raw, app.DefaultNormal().Name) {
			t.Errorf("remote or non-app page accepted: %s", raw)
		}
	}
}

func TestCDPWebSocketBoundary(t *testing.T) {
	for _, raw := range []string{"ws://example.invalid:58321/devtools/page/a", "ws://localhost.example.invalid:58321/devtools/page/a", "ws://127.0.0.1:58322/devtools/page/a", "ws://user@127.0.0.1:58321/devtools/page/a", "ws://127.0.0.1:58321/unrelated", "ws://127.0.0.1:58321/devtools/page/a?redirect=1", "wss://127.0.0.1:58321/devtools/page/a"} {
		if _, err := validateCDPWebSocket(raw, 58321); err == nil {
			t.Errorf("unsafe URL accepted: %s", raw)
		}
	}
	if got, err := validateCDPWebSocket("ws://localhost:58321/devtools/page/a", 58321); err != nil || !strings.Contains(got, "127.0.0.1:58321") {
		t.Fatalf("localhost not pinned to loopback: %s %v", got, err)
	}
	if _, err := validateCDPWebSocket("ws://127.0.0.2:58321/devtools/page/a", 58321); err == nil {
		t.Fatal("different loopback host accepted")
	}
}

func TestCDPJSONRejectsRedirectsAndOversizedResponses(t *testing.T) {
	var followed atomic.Int32
	foreign := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { followed.Add(1); _, _ = fmt.Fprint(w, `[]`) }))
	defer foreign.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, foreign.URL, http.StatusFound) }))
	defer redirect.Close()
	var dst interface{}
	if err := readCDPJSON(serverPort(redirect), "/json/list", &dst); err == nil || followed.Load() != 0 {
		t.Fatal("CDP followed a redirect")
	}
	large := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprint(w, strings.Repeat(" ", maxCDPJSONSize+1))
	}))
	defer large.Close()
	if err := readCDPJSON(serverPort(large), "/json/list", &dst); err == nil {
		t.Fatal("oversized response accepted")
	}
}

func TestCheckPortRejectsForeignWebsocket(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode([]Target{{ID: "a", Type: "page", URL: "https://127.0.0.1/app", WebSocketDebuggerURL: "ws://example.invalid:58321/devtools/page/a"}})
	}))
	defer s.Close()
	if got := CheckPort(serverPort(s)); len(got) != 0 {
		t.Fatal("foreign WebSocket target accepted")
	}
}

func TestFindPortRequiresOwnerAndMatchingApp(t *testing.T) {
	var s *httptest.Server
	var pageURL atomic.Value
	pageURL.Store("https://127.0.0.1:3000/app")
	s = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode([]Target{{ID: "a", Type: "page", URL: pageURL.Load().(string), WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/a", serverPort(s))}})
	}))
	defer s.Close()
	port := serverPort(s)
	cfg := app.Config{Name: app.DefaultNormal().Name, Port: port}
	if _, ok := findCDPPortWithOwner(cfg, func(int) bool { return false }); ok {
		t.Fatal("unowned endpoint reused")
	}
	if got, ok := findCDPPortWithOwner(cfg, func(p int) bool { return p == port }); !ok || got != port {
		t.Fatal("owned normal app not reused")
	}
	pageURL.Store("file:///Applications/Antigravity IDE.app/out/workbench.html")
	if _, ok := findCDPPortWithOwner(cfg, func(p int) bool { return p == port }); ok {
		t.Fatal("IDE endpoint accepted for normal app")
	}
}

func TestNormalAppCanReuseOwnedRandomPort(t *testing.T) {
	var s *httptest.Server
	s = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode([]Target{{ID: "a", Type: "page", URL: "http://127.0.0.1/app", WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/a", serverPort(s))}})
	}))
	defer s.Close()
	port := serverPort(s)
	if got, ok := findCDPPortWithOwner(app.DefaultNormal(), func(p int) bool { return p == port }, port); !ok || got != port {
		t.Fatal("normal app native random port not reused")
	}
}

func TestBrowserWSURLRejectsOffHostAddress(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"webSocketDebuggerUrl": "ws://example.invalid/devtools/browser/foreign"})
	}))
	defer s.Close()
	if _, err := getBrowserWSURL(serverPort(s)); err == nil {
		t.Fatal("foreign browser address accepted")
	}
}

func TestNormalAppReusesOwnedBrowserWithNoOpenWindows(t *testing.T) {
	var s *httptest.Server
	s = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/json/list" {
			_, _ = fmt.Fprint(w, "[]")
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"webSocketDebuggerUrl": fmt.Sprintf("ws://127.0.0.1:%d/devtools/browser/live", serverPort(s))})
	}))
	defer s.Close()
	port := serverPort(s)
	if got, ok := findCDPPortWithOwner(app.DefaultNormal(), func(p int) bool { return p == port }, port); !ok || got != port {
		t.Fatal("background normal app would be unnecessarily restarted")
	}
}

func TestEnsureTargetInjectedProtocolAndVerification(t *testing.T) {
	var installed atomic.Bool
	var registrations atomic.Int32
	var legacy atomic.Bool
	var fingerprint atomic.Value
	fingerprint.Store("")
	upgrader := websocket.Upgrader{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Page.addScriptToEvaluateOnNewDocument":
				registrations.Add(1)
			case "Runtime.evaluate":
				expression, _ := cmd.Params["expression"].(string)
				if cmd.Params["returnByValue"] == true {
					matched := installed.Load()
					if strings.Contains(expression, "Cleanup") {
						matched = matched && legacy.Load()
					} else if strings.Contains(expression, "PatchFingerprint") {
						matched = matched && fingerprint.Load().(string) != "" && strings.Contains(expression, fmt.Sprintf("%q", fingerprint.Load().(string)))
					}
					result["result"] = map[string]interface{}{"value": matched}
				} else {
					installed.Store(true)
					prefix, _, _ := strings.Cut(expression, ";\n")
					_, raw, _ := strings.Cut(prefix, " = ")
					var value string
					_ = json.Unmarshal([]byte(raw), &value)
					fingerprint.Store(value)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer s.Close()
	target := Target{ID: "a", DebugPort: serverPort(s), WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/a", serverPort(s))}
	if ok, _, err := EnsureTargetInjected(target, string(resources.OverlayJS)); !ok || err != nil {
		t.Fatalf("injection not verified: %v %v", ok, err)
	}
	if ok, _, err := EnsureTargetInjected(target, string(resources.OverlayJS)); !ok || err != nil {
		t.Fatal("installed document not recognized")
	}
	if registrations.Load() != 1 {
		t.Fatalf("duplicate registration: %d", registrations.Load())
	}
	if ok, _, err := EnsureTargetInjected(target, string(resources.OverlayJS)+"\n// dictionary update"); !ok || err != nil {
		t.Fatalf("new dictionary not reinstalled: %v", err)
	}
	if registrations.Load() != 2 {
		t.Fatal("new fingerprint did not replace the old dictionary")
	}
	legacy.Store(true)
	fingerprint.Store("")
	if ok, permanent, err := EnsureTargetInjected(target, string(resources.OverlayJS)); ok || !permanent || err == nil || !strings.Contains(err.Error(), "重新加载") {
		t.Fatalf("legacy observer must require reload: %v %v %v", ok, permanent, err)
	}
}

func TestSwarmBoardTargetRequiresExpectedPluginFrame(t *testing.T) {
	tests := []struct {
		name, kind, address string
		want                bool
	}{
		{"built-in frame", "iframe", "plugin://swarm--swarm_board-ab12c/?opaque=example", true},
		{"built-in frame 4-digit port", "iframe", "plugin://swarm--swarm_board-7192/?token=opaque", true},
		{"top-level page", "page", "plugin://swarm--swarm_board-ab12c/", false},
		{"other scheme", "iframe", "https://swarm--swarm_board-ab12c/", false},
		{"other plugin", "iframe", "plugin://other--swarm_board-ab12c/", false},
		{"spoofed suffix", "iframe", "plugin://swarm--swarm_board-ab12c.example/", false},
		{"empty id", "iframe", "plugin://swarm--swarm_board-/", false},
		{"malformed id", "iframe", "plugin://swarm--swarm_board-ab_12/", false},
		{"credentials", "iframe", "plugin://user@swarm--swarm_board-ab12c/", false},
		{"explicit port", "iframe", "plugin://swarm--swarm_board-ab12c:1234/", false},
		{"other path", "iframe", "plugin://swarm--swarm_board-ab12c/preview", false},
		{"encoded path", "iframe", "plugin://swarm--swarm_board-ab12c/%2f", false},
		{"fragment", "iframe", "plugin://swarm--swarm_board-ab12c/#other", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			target := Target{Type: tt.kind, URL: tt.address}
			if got := isSwarmBoardTarget(target); got != tt.want {
				t.Fatalf("isSwarmBoardTarget = %v, want %v", got, tt.want)
			}
			if tt.want {
				for _, cfg := range []app.Config{app.DefaultNormal(), app.DefaultIDE()} {
					if ok, kind := candidateTarget(target, cfg); !ok || kind != swarmFrame {
						t.Fatalf("%s did not recognize its Swarm frame: %v %d", cfg.Name, ok, kind)
					}
				}
			}
		})
	}
}

func TestSwarmRendererGuardRejectsDifferentDocuments(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is needed to exercise the renderer guard")
	}
	const harness = `
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = process.argv[1];
const valid = { protocol: 'plugin:', hostname: 'swarm--swarm_board-ab12c', pathname: '/' };
for (const [location, markers, expected] of [
  [valid, true, true],
  [{...valid, protocol: 'https:'}, true, false],
  [{...valid, hostname: 'swarm--swarm_board-zz999'}, true, false],
  [{...valid, pathname: '/preview'}, true, false],
  [valid, false, false],
]) {
  const context = {location, document: {querySelector: () => markers ? {} : null}};
  vm.runInNewContext(source, context);
  assert.equal(context.patched === true, expected);
}`
	cmd := exec.Command(node, "-e", harness, swarmBoardInjectionSource("globalThis.patched = true;", "swarm--swarm_board-ab12c"))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Swarm renderer guard failed: %v\n%s", err, output)
	}
}

func TestSwarmInjectionIsGuardedAndDoesNotPersistOrIncludeCustomData(t *testing.T) {
	var installed atomic.Bool
	var executions, registrations atomic.Int32
	var captured atomic.Value
	upgrader := websocket.Upgrader{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Page.addScriptToEvaluateOnNewDocument":
				registrations.Add(1)
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				if cmd.Params["returnByValue"] == true {
					value := installed.Load()
					if strings.Contains(expr, "Cleanup") {
						value = false
					}
					result["result"] = map[string]interface{}{"value": value}
				} else {
					captured.Store(expr)
					executions.Add(1)
					installed.Store(true)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer server.Close()
	port := serverPort(server)
	target := Target{ID: "swarm", Type: "iframe", URL: "plugin://swarm--swarm_board-ab12c/?opaque=private-query-sentinel",
		DebugPort: port, WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/swarm", port)}
	for i := 0; i < 2; i++ {
		if ok, _, err := ensureTargetInjected(target, "CUSTOM_TRANSLATION_SENTINEL", swarmFrame); !ok || err != nil {
			t.Fatalf("Swarm injection failed: %v %v", ok, err)
		}
		installed.Store(false)
	}
	if executions.Load() != 2 || registrations.Load() != 0 {
		t.Fatalf("got %d executions and %d persistent registrations", executions.Load(), registrations.Load())
	}
	expr := captured.Load().(string)
	for _, want := range []string{"location.protocol !== 'plugin:'", `location.hostname !== "swarm--swarm_board-ab12c"`,
		"swarm-tabs", "swarm-empty-state", "No swarm in this conversation"} {
		if !strings.Contains(expr, want) {
			t.Errorf("missing renderer guard or script content %q", want)
		}
	}
	for _, forbidden := range []string{"private-query-sentinel", "CUSTOM_TRANSLATION_SENTINEL"} {
		if strings.Contains(expr, forbidden) {
			t.Fatalf("injected an unrelated value: %s", forbidden)
		}
	}
	target.URL = "plugin://swarm--swarm_board-ab12c/preview"
	if ok, _, err := ensureTargetInjected(target, "", swarmFrame); ok || err == nil {
		t.Fatal("untrusted navigation was accepted")
	}
}

func TestIDEAgentFrameCandidates(t *testing.T) {
	tests := []struct {
		name, typ, url string
		want           bool
	}{
		{"local agent iframe", "iframe", "http://127.0.0.1:63517/?session=opaque", true},
		{"standalone settings iframe", "iframe", "http://127.0.0.1:63517/settings-standalone?session=opaque", true},
		{"conversation route iframe", "iframe", "http://127.0.0.1:63517/c/00000000-0000-4000-8000-000000000001?extensionView=true", true},
		{"customizations browse iframe", "iframe", "http://127.0.0.1:63517/customizations/browse?extensionView=true", true},
		{"history route iframe", "iframe", "http://127.0.0.1:63517/history", true},
		{"conversation traversal rejected", "iframe", "http://127.0.0.1:63517/c/a/b", false},
		{"sidecar dotdot rejected", "iframe", "http://127.0.0.1:63517/sidecars/..", false},
		{"top-level preview", "page", "http://127.0.0.1:63517/", false},
		{"remote host", "iframe", "http://example.test:63517/", false},
		{"spoofed host", "iframe", "http://127.0.0.1.example.test:63517/", false},
		{"username", "iframe", "http://user@127.0.0.1:63517/", false},
		{"other loopback", "iframe", "http://127.0.0.2:63517/", false},
		{"no explicit port", "iframe", "http://127.0.0.1/", false},
		{"invalid port", "iframe", "http://127.0.0.1:65536/", false},
		{"https", "iframe", "https://127.0.0.1:63517/", false},
		{"different route", "iframe", "http://127.0.0.1:63517/preview", false},
		{"settings route prefix", "iframe", "http://127.0.0.1:63517/settings-standalone/preview", false},
		{"encoded route", "iframe", "http://127.0.0.1:63517/%2f", false},
		{"fragment", "iframe", "http://127.0.0.1:63517/#route", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			target := Target{Type: tt.typ, URL: tt.url}
			port, ok := ideAgentFramePort(target)
			if ok != tt.want || (ok && port != 63517) {
				t.Fatalf("got port=%d, accepted=%v", port, ok)
			}
			candidate, _ := candidateTarget(target, app.DefaultIDE())
			if candidate != tt.want {
				t.Fatalf("IDE target candidate = %v", candidate)
			}
		})
	}
}

func TestIDEAgentListenerRequiresExpectedProcessAncestry(t *testing.T) {
	root := t.TempDir()
	cfg := app.DefaultIDE()
	ideExe := filepath.Join(root, "Antigravity IDE.app", "Contents", "MacOS", cfg.Exe)
	agyName := "agy"
	if app.IsWindows {
		agyName += ".exe"
	}
	agentExe := filepath.Join(root, ".gemini", "bin", agyName)
	for _, p := range []string{ideExe, agentExe} {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("test executable"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const debugPort, agentPort = 58322, 63517
	baseConnections := []procnet.ConnectionStat{
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: debugPort}, Pid: 100},
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: agentPort}, Pid: 300},
	}
	baseProcesses := map[int32]ideAgentProcess{
		100: {name: cfg.Exe, exe: ideExe},
		200: {parent: 100, name: cfg.Exe, exe: ideExe},
		300: {parent: 200, name: agyName, exe: agentExe},
	}
	tests := []struct {
		name   string
		change func([]procnet.ConnectionStat, map[int32]ideAgentProcess)
		want   bool
	}{
		{"IDE child agent", nil, true},
		{"different executable", func(_ []procnet.ConnectionStat, ps map[int32]ideAgentProcess) {
			p := ps[300]
			p.exe = ideExe
			ps[300] = p
		}, false},
		{"different IDE instance", func(_ []procnet.ConnectionStat, ps map[int32]ideAgentProcess) {
			p := ps[200]
			p.parent = 999
			ps[200] = p
		}, false},
		{"missing parent", func(_ []procnet.ConnectionStat, ps map[int32]ideAgentProcess) { delete(ps, 200) }, false},
		{"cyclic ancestry", func(_ []procnet.ConnectionStat, ps map[int32]ideAgentProcess) {
			p := ps[200]
			p.parent = 300
			ps[200] = p
		}, false},
		{"other debug owner", func(_ []procnet.ConnectionStat, ps map[int32]ideAgentProcess) {
			p := ps[100]
			p.exe = agentExe
			ps[100] = p
		}, false},
		{"nonloopback agent listener", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) { cs[1].Laddr.IP = "0.0.0.0" }, false},
		{"other loopback listener", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) { cs[1].Laddr.IP = "127.0.0.2" }, false},
		{"not listening", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) { cs[1].Status = "ESTABLISHED" }, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			connections := append([]procnet.ConnectionStat(nil), baseConnections...)
			processes := make(map[int32]ideAgentProcess)
			for pid, p := range baseProcesses {
				processes[pid] = p
			}
			if tt.change != nil {
				tt.change(connections, processes)
			}
			lookup := func(pid int32) (ideAgentProcess, bool) { p, ok := processes[pid]; return p, ok }
			if got := trustedIDEAgentOwner(connections, agentPort, debugPort, agentExe, cfg, lookup); got != tt.want {
				t.Fatalf("trustedIDEAgentOwner = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestIDEAgentInjectionDoesNotPersistAcrossNavigation(t *testing.T) {
	var installed atomic.Bool
	var executions, registrations atomic.Int32
	var captured atomic.Value
	upgrader := websocket.Upgrader{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Page.addScriptToEvaluateOnNewDocument":
				registrations.Add(1)
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				if cmd.Params["returnByValue"] == true {
					value := installed.Load()
					if strings.Contains(expr, "Cleanup") {
						value = false
					}
					result["result"] = map[string]interface{}{"value": value}
				} else {
					captured.Store(expr)
					executions.Add(1)
					installed.Store(true)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer s.Close()
	debugPort := serverPort(s)
	target := Target{ID: "agent", Type: "iframe", URL: "http://127.0.0.1:63517/?opaque=test-sentinel", DebugPort: debugPort, WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/agent", debugPort)}
	for _, route := range []string{"/", "/settings-standalone", "/settings-standalone"} {
		target.URL = "http://127.0.0.1:63517" + route + "?opaque=test-sentinel"
		if ok, _, err := ensureTargetInjected(target, string(resources.OverlayJS), 63517); !ok || err != nil {
			t.Fatalf("frame injection failed: %v %v", ok, err)
		}
		expr := captured.Load().(string)
		if !strings.Contains(expr, "location.pathname !== "+strconv.Quote(route)) {
			t.Fatalf("guard does not match route %q", route)
		}
		installed.Store(false)
	}
	if executions.Load() != 3 || registrations.Load() != 0 {
		t.Fatalf("got %d executions and %d persistent registrations", executions.Load(), registrations.Load())
	}
	expr := captured.Load().(string)
	for _, want := range []string{"location.hostname !== '127.0.0.1'", `location.port !== "63517"`, `location.pathname !== "/settings-standalone"`, "document.getElementById('root')"} {
		if !strings.Contains(expr, want) {
			t.Errorf("missing renderer guard %q", want)
		}
	}
	if strings.Contains(expr, "test-sentinel") {
		t.Fatal("the target query leaked into the injected script")
	}
	target.URL = "http://127.0.0.1:63517/preview"
	if ok, _, err := ensureTargetInjected(target, string(resources.OverlayJS), 63517); ok || err == nil {
		t.Fatal("untrusted frame route was accepted")
	}
}

func TestIDEAgentRendererGuardRejectsOtherDocuments(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is needed to exercise the JavaScript guard")
	}
	const harness = `
const vm = require('node:vm');
const assert = require('node:assert/strict');
const sources = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const good = { protocol: 'http:', hostname: '127.0.0.1', port: '63517', pathname: '/' };
for (const [source, location, root, expected] of [
  [sources.root, good, true, true],
  [sources.root, {...good, hostname: 'example.test'}, true, false],
  [sources.root, {...good, protocol: 'https:'}, true, false],
  [sources.root, {...good, port: '63518'}, true, false],
  [sources.root, {...good, pathname: '/preview'}, true, false],
  [sources.root, {...good, pathname: '/settings-standalone'}, true, false],
  [sources.root, good, false, false],
  [sources.settings, {...good, pathname: '/settings-standalone'}, true, true],
  [sources.settings, good, true, false],
  [sources.settings, {...good, pathname: '/settings-standalone/preview'}, true, false],
]) {
  const context = { location, document: { getElementById: () => root ? {} : null } };
  vm.runInNewContext(source, context);
  assert.equal(context.patched === true, expected);
}`
	cmd := exec.Command(node, "-e", harness)
	sources, err := json.Marshal(map[string]string{
		"root":     ideAgentInjectionSource("globalThis.patched = true;", 63517, "/"),
		"settings": ideAgentInjectionSource("globalThis.patched = true;", 63517, "/settings-standalone"),
	})
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stdin = strings.NewReader(string(sources))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("renderer guard failed: %v\n%s", err, output)
	}
}

func TestNormalAppPageEndpointAndOriginParsing(t *testing.T) {
	tests := []struct {
		name       string
		typ, url   string
		wantHost   string
		wantPort   int
		wantOrigin string
		wantOK     bool
	}{
		{"internal https loopback with port", "page", "https://127.0.0.1:64728/c/abc", "127.0.0.1", 64728, "https://127.0.0.1:64728", true},
		{"localhost http dev server", "page", "http://LOCALHOST:8000/", "localhost", 8000, "http://localhost:8000", true},
		{"ipv6 loopback with port", "page", "http://[::1]:5173/app", "::1", 5173, "http://[::1]:5173", true},
		{"default https port", "page", "https://127.0.0.1/app", "127.0.0.1", 443, "https://127.0.0.1", true},
		{"default http port", "page", "http://localhost/", "localhost", 80, "http://localhost", true},
		{"empty target type allowed", "", "https://127.0.0.1:64728/", "127.0.0.1", 64728, "https://127.0.0.1:64728", true},
		{"splash data url has no tcp port", "page", "data:text/html,<html></html>", "", 0, "", false},
		{"iframe rejected", "iframe", "https://127.0.0.1:64728/", "", 0, "", false},
		{"other loopback rejected", "page", "http://127.0.0.2:8000/", "", 0, "", false},
		{"external host rejected", "page", "https://github.com/yuexps/Antigravity-Hans", "", 0, "", false},
		{"credentials rejected", "page", "http://user@127.0.0.1:8000/", "", 0, "", false},
		{"invalid port rejected", "page", "http://127.0.0.1:70000/", "", 0, "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			target := Target{Type: tt.typ, URL: tt.url}
			ep, ok := normalAppPageEndpoint(target)
			if ok != tt.wantOK || ep.host != tt.wantHost || ep.port != tt.wantPort {
				t.Fatalf("normalAppPageEndpoint(%q, %q) = (%+v, %v), want ({host:%q port:%d}, %v)", tt.typ, tt.url, ep, ok, tt.wantHost, tt.wantPort, tt.wantOK)
			}
			origin, originOK := normalAppPageOrigin(target)
			if originOK != tt.wantOK || origin != tt.wantOrigin {
				t.Fatalf("normalAppPageOrigin(%q, %q) = (%q, %v), want (%q, %v)", tt.typ, tt.url, origin, originOK, tt.wantOrigin, tt.wantOK)
			}
		})
	}
}

func TestNormalAppRendererOriginGuard(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is needed to exercise the renderer origin guard")
	}
	const harness = `
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = process.argv[1];
for (const [origin, expected] of [
  ['https://127.0.0.1:64728', true],
  ['http://127.0.0.1:64728', false],
  ['https://127.0.0.1:8000', false],
  ['http://127.0.0.1:8000', false],
  ['https://[::1]:64728', false],
  ['https://example.invalid', false],
]) {
  const ctx = { location: { origin } };
  vm.runInNewContext(source, ctx);
  assert.equal(ctx.patched === true, expected, origin);
}`
	cmd := exec.Command(node, "-e", harness, normalAppInjectionSource("globalThis.patched = true;", "https://127.0.0.1:64728"))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("normal app origin guard failed: %v\n%s", err, output)
	}
}

func TestNormalAppListenerRequiresBundledProcessAncestry(t *testing.T) {
	root := t.TempDir()
	cfg := app.DefaultNormal()
	var mainExe, serverExe string
	if app.IsMac {
		mainExe = filepath.Join(root, "Antigravity.app", "Contents", "MacOS", cfg.Exe)
		serverExe = filepath.Join(root, "Antigravity.app", "Contents", "Resources", "bin", "language_server")
	} else {
		mainExe = filepath.Join(root, "Antigravity", cfg.Exe)
		serverName := "language_server"
		if app.IsWindows {
			serverName += ".exe"
		}
		serverExe = filepath.Join(root, "Antigravity", "resources", "bin", serverName)
	}
	nodeExe := filepath.Join(root, "nodejs", "node.exe")
	siblingExe := filepath.Join(root, "Antigravity-Evil", "server.exe")
	agyName := "agy"
	if app.IsWindows {
		agyName += ".exe"
	}
	agyExe := filepath.Join(root, ".gemini", "bin", agyName)
	for _, p := range []string{mainExe, serverExe, nodeExe, siblingExe, agyExe} {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("test executable"), 0600); err != nil {
			t.Fatal(err)
		}
	}

	const debugPort, pagePort = 58321, 64728
	baseConnections := []procnet.ConnectionStat{
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: debugPort}, Pid: 100},
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: pagePort}, Pid: 300},
	}
	baseProcesses := map[int32]ideAgentProcess{
		100: {name: cfg.Exe, exe: mainExe},
		200: {parent: 100, name: cfg.Exe, exe: mainExe},
		300: {parent: 100, name: filepath.Base(serverExe), exe: serverExe},
	}

	tests := []struct {
		name   string
		host   string
		change func([]procnet.ConnectionStat, map[int32]ideAgentProcess) []procnet.ConnectionStat
		want   bool
	}{
		{"bundled language_server child of Antigravity", "127.0.0.1", nil, true},
		{"bundled language_server grandchild via helper", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			p := ps[300]
			p.parent = 200
			ps[300] = p
			return cs
		}, true},
		{"main Antigravity process listening directly", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Pid = 100
			return cs
		}, true},
		{"ipv6 loopback listener matches ::1 url", "::1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::1"
			return cs
		}, true},
		{"ipv6 loopback listener rejected for 127.0.0.1 url", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::1"
			return cs
		}, false},
		{"ipv4 loopback listener rejected for ::1 url", "::1", nil, false},
		{"ipv4-mapped ipv6 loopback listener matches 127.0.0.1 url", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::ffff:127.0.0.1"
			return cs
		}, true},
		{"ipv4-mapped ipv6 loopback listener rejected for ::1 url", "::1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::ffff:127.0.0.1"
			return cs
		}, false},
		{"trusted ipv4 plus untrusted ::1 listener rejected for ::1 url", "::1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::1", Port: pagePort}, Pid: 400})
		}, false},
		{"trusted ipv4 plus untrusted ::1 listener rejected for localhost url", "localhost", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::1", Port: pagePort}, Pid: 400})
		}, false},
		{"trusted ipv4 plus untrusted wildcard :: listener rejected for localhost url", "localhost", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::", Port: pagePort}, Pid: 400})
		}, false},
		{"trusted ipv4 plus unreadable pid 0 ::1 listener rejected for localhost url", "localhost", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::1", Port: pagePort}, Pid: 0})
		}, false},
		{"trusted ipv4 plus untrusted ::1 listener still allows explicit 127.0.0.1 url", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::1", Port: pagePort}, Pid: 400})
		}, true},
		{"single trusted ipv4 listener allows localhost url", "localhost", nil, true},
		{"extra allowed agy child", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[300] = ideAgentProcess{parent: 100, name: agyName, exe: agyExe}
			return cs
		}, true},
		{"external local dev server (unrelated node.exe)", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			cs[1].Pid = 400
			return cs
		}, false},
		{"dev server spawned inside Antigravity terminal rejected by install root", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 300, name: "node.exe", exe: nodeExe}
			cs[1].Pid = 400
			return cs
		}, false},
		{"sibling prefix-collision directory rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 100, name: "server.exe", exe: siblingExe}
			cs[1].Pid = 400
			return cs
		}, false},
		{"other Antigravity instance language_server rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			p := ps[300]
			p.parent = 999
			ps[300] = p
			return cs
		}, false},
		{"non-loopback 0.0.0.0 listener rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "0.0.0.0"
			return cs
		}, false},
		{"other loopback 127.0.0.2 listener rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "127.0.0.2"
			return cs
		}, false},
		{"non-LISTEN socket rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Status = "ESTABLISHED"
			return cs
		}, false},
		{"cyclic ancestry rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[200] = ideAgentProcess{parent: 300, name: cfg.Exe, exe: mainExe}
			ps[300] = ideAgentProcess{parent: 200, name: filepath.Base(serverExe), exe: serverExe}
			return cs
		}, false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			connections := append([]procnet.ConnectionStat(nil), baseConnections...)
			processes := make(map[int32]ideAgentProcess, len(baseProcesses))
			for pid, p := range baseProcesses {
				processes[pid] = p
			}
			if tt.change != nil {
				connections = tt.change(connections, processes)
			}
			lookup := func(pid int32) (ideAgentProcess, bool) { p, ok := processes[pid]; return p, ok }
			ep := normalAppEndpoint{host: tt.host, port: pagePort}
			if got := trustedNormalAppPageOwner(connections, ep, debugPort, agyExe, cfg, lookup); got != tt.want {
				t.Fatalf("trustedNormalAppPageOwner(%+v) = %v, want %v", ep, got, tt.want)
			}
		})
	}
}

func TestNormalAppInstallRootAndPathWithinDir(t *testing.T) {
	root := t.TempDir()
	macBundleContents := filepath.Join(root, "Antigravity.app", "Contents")
	macMain := filepath.Join(macBundleContents, "MacOS", "Antigravity")
	macServer := filepath.Join(macBundleContents, "Resources", "bin", "language_server")
	if got := normalAppInstallRoot(macMain); !safeio.SamePath(got, macBundleContents) {
		t.Fatalf("macOS installRoot = %q, want %q", got, macBundleContents)
	}
	if !pathWithinDir(macServer, macBundleContents) {
		t.Fatalf("bundled macOS language_server should be within %q", macBundleContents)
	}
	if pathWithinDir(filepath.Join(root, "usr", "local", "bin", "node"), macBundleContents) {
		t.Fatal("external binary must not match macOS installRoot")
	}

	flatRoot := filepath.Join(root, "Antigravity")
	flatMain := filepath.Join(flatRoot, "antigravity")
	if got := normalAppInstallRoot(flatMain + " (deleted)"); !safeio.SamePath(got, flatRoot) {
		t.Fatalf("flat installRoot with (deleted) = %q, want %q", got, flatRoot)
	}
	if !pathWithinDir(filepath.Join(flatRoot, "resources", "bin", "language_server"), flatRoot) {
		t.Fatal("bundled language_server should be within flatRoot")
	}
	if pathWithinDir(filepath.Join(root, "Antigravity-Other", "node"), flatRoot) {
		t.Fatal("prefix-colliding sibling dir must not match flatRoot")
	}
	if pathWithinDir(flatRoot, flatRoot) {
		t.Fatal("root directory itself must not match as a child file")
	}
}

func TestWatcherRevokesBridgeAndScriptsWhenTargetBecomesNonCandidateOrUntrusted(t *testing.T) {
	var removedScriptsMu sync.Mutex
	var removedScripts []string
	var restored atomic.Bool
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Page.addScriptToEvaluateOnNewDocument":
				result["identifier"] = "script-42"
			case "Page.removeScriptToEvaluateOnNewDocument":
				if id, ok := cmd.Params["identifier"].(string); ok {
					removedScriptsMu.Lock()
					removedScripts = append(removedScripts, id)
					removedScriptsMu.Unlock()
				}
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				if strings.Contains(expr, "__antigravityZhExitAndRestore") {
					restored.Store(true)
					result["result"] = map[string]interface{}{"value": true}
				} else if cmd.Params["returnByValue"] == true {
					value := !strings.Contains(expr, "Cleanup") && restored.Load()
					result["result"] = map[string]interface{}{"value": value}
				} else {
					restored.Store(true)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()

	debugPort := serverPort(srv)
	target := Target{
		ID:                   "t1",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/abc",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t1", debugPort),
	}

	// 1. 确认 ensureTargetInjectedContext 返回注册的 script identifier
	injected, _, scriptIDs, err := ensureTargetInjectedContext(context.Background(), target, "/* overlay */", 0)
	if err != nil || !injected || len(scriptIDs) != 1 || scriptIDs[0] != "script-42" {
		t.Fatalf("expected scriptIDs=[script-42], got injected=%v scriptIDs=%v err=%v", injected, scriptIDs, err)
	}

	// 2. 目标导航到非候选外部网站时，Target.targetInfoChanged 必须立即取消桥接、清空状态、移除新文档脚本并恢复原文
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	sessCtx, sessCancel := context.WithCancel(context.Background())
	w.injectedSet["t1"] = true
	w.knownTopTargets["t1"] = target
	w.bridgeSessions["t1"] = &bridgeSession{cancel: sessCancel}
	w.newDocScripts["t1"] = []string{"script-42"}
	restored.Store(false)

	notifPayload, _ := json.Marshal(map[string]interface{}{
		"method": "Target.targetInfoChanged",
		"params": map[string]interface{}{
			"targetInfo": map[string]interface{}{
				"targetId": "t1",
				"type":     "page",
				"title":    "External Site",
				"url":      "https://example.invalid/",
			},
		},
	})
	w.handleNotification(notifPayload)
	w.wg.Wait()

	if sessCtx.Err() == nil {
		t.Fatal("existing bridge session must be cancelled when target navigates to non-candidate URL")
	}
	if w.injectedSet["t1"] || w.knownTopTargets["t1"].ID != "" || w.bridgeSessions["t1"] != nil || len(w.newDocScripts["t1"]) != 0 {
		t.Fatal("tracked target state must be cleared on non-candidate navigation")
	}
	removedScriptsMu.Lock()
	gotRemoved := append([]string(nil), removedScripts...)
	removedScriptsMu.Unlock()
	if len(gotRemoved) != 1 || gotRemoved[0] != "script-42" {
		t.Fatalf("expected Page.removeScriptToEvaluateOnNewDocument(script-42), got %v", gotRemoved)
	}
	if !restored.Load() {
		t.Fatal("expected restoreTargetExpression evaluated on revoked target")
	}

	// 3. 目标仍为回环 URL 但端口失去信任时，verifyInjectedTarget 必须撤销桥接、移除脚本并恢复原文
	sessCtx2, sessCancel2 := context.WithCancel(context.Background())
	w.injectedSet["t1"] = true
	w.knownTopTargets["t1"] = target
	w.bridgeSessions["t1"] = &bridgeSession{cancel: sessCancel2}
	w.newDocScripts["t1"] = []string{"script-99"}
	restored.Store(false)
	removedScriptsMu.Lock()
	removedScripts = nil
	removedScriptsMu.Unlock()

	untrusted := target
	untrusted.URL = "http://127.0.0.1:1/"
	w.verifyInjectedTarget(untrusted, 0)

	if sessCtx2.Err() == nil {
		t.Fatal("bridge session must be cancelled when trust is revoked in verifyInjectedTarget")
	}
	if w.injectedSet["t1"] || w.knownTopTargets["t1"].ID != "" || w.bridgeSessions["t1"] != nil || len(w.newDocScripts["t1"]) != 0 {
		t.Fatal("tracked target state must be cleared when trust is revoked")
	}
	removedScriptsMu.Lock()
	gotRemoved2 := append([]string(nil), removedScripts...)
	removedScriptsMu.Unlock()
	if len(gotRemoved2) != 1 || gotRemoved2[0] != "script-99" {
		t.Fatalf("expected Page.removeScriptToEvaluateOnNewDocument(script-99), got %v", gotRemoved2)
	}
	if !restored.Load() {
		t.Fatal("expected restoreTargetExpression evaluated when trust is revoked")
	}
}

func TestWatcherRecoversHistoricalNewDocScriptsAcrossRestart(t *testing.T) {
	var removedMu sync.Mutex
	var removed []string
	var restored atomic.Bool
	var installed atomic.Bool
	var storedScriptsMu sync.Mutex
	var storedScripts []string

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Page.addScriptToEvaluateOnNewDocument":
				result["identifier"] = "script-persisted-1"
			case "Page.removeScriptToEvaluateOnNewDocument":
				if id, ok := cmd.Params["identifier"].(string); ok {
					removedMu.Lock()
					removed = append(removed, id)
					removedMu.Unlock()
				}
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "__antigravityZhExitAndRestore"):
					restored.Store(true)
					installed.Store(false)
					storedScriptsMu.Lock()
					storedScripts = nil
					storedScriptsMu.Unlock()
					result["result"] = map[string]interface{}{"value": true}
				case strings.Contains(expr, "Array.isArray(window.__antigravityZhNewDocScripts)") && cmd.Params["returnByValue"] == true:
					storedScriptsMu.Lock()
					vals := make([]interface{}, len(storedScripts))
					for i, s := range storedScripts {
						vals[i] = s
					}
					storedScriptsMu.Unlock()
					result["result"] = map[string]interface{}{"value": vals}
				case cmd.Params["returnByValue"] == true:
					val := installed.Load() && !strings.Contains(expr, "Cleanup")
					result["result"] = map[string]interface{}{"value": val}
				default:
					installed.Store(true)
					if strings.Contains(expr, "script-persisted-1") {
						storedScriptsMu.Lock()
						storedScripts = append(storedScripts, "script-persisted-1")
						storedScriptsMu.Unlock()
					}
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()

	debugPort := serverPort(srv)
	target := Target{
		ID:                   "t-restart",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/abc",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-restart", debugPort),
	}

	// A. 首次注入后，页面处于“已注入”状态；模拟工具重启后再次检测已注入页面，应从页面读回历史 script ID。
	installed.Store(true)
	storedScripts = []string{"script-from-page"}
	injected, _, recoveredIDs, err := ensureTargetInjectedContext(context.Background(), target, "/* overlay */", 0)
	if err != nil || !injected || len(recoveredIDs) != 1 || recoveredIDs[0] != "script-from-page" {
		t.Fatalf("expected historical script ID recovered from already-injected page, got injected=%v ids=%v err=%v", injected, recoveredIDs, err)
	}

	// B. 持久化恢复：Watcher 1 登记并落盘 script ID；Watcher 2 重启加载后，即便页面已刷新清空 window 变量并导航至不可信回环页，仍能移除旧脚本。
	configDir := t.TempDir()
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu1 sync.Mutex
	w1 := newSessionWatcherWithConfigDir(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu1, configDir)
	w1.mu.Lock()
	w1.recordNewDocScriptsLocked("t-restart", "script-persisted-1")
	w1.mu.Unlock()
	w1.syncPersistedNewDocScripts()

	// 模拟页面刷新清空内存变量后工具重启，且此时目标已经导航至不可信回环端口
	storedScriptsMu.Lock()
	storedScripts = nil
	storedScriptsMu.Unlock()
	restored.Store(false)

	var mu2 sync.Mutex
	w2 := newSessionWatcherWithConfigDir(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu2, configDir)
	w2.trustNormalPage = func(_ context.Context, _ Target, _ app.Config) bool { return false }
	if ids := w2.newDocScripts["t-restart"]; len(ids) != 1 || ids[0] != "script-persisted-1" {
		t.Fatalf("expected persisted script IDs loaded on restart, got %v", ids)
	}

	untrustedTarget := target
	untrustedTarget.URL = "http://127.0.0.1:8000/"
	w2.injectIfMatch(untrustedTarget, untrustedTarget.URL, "主动初检")
	w2.wg.Wait()

	removedMu.Lock()
	gotRemoved := append([]string(nil), removed...)
	removedMu.Unlock()
	if len(gotRemoved) != 1 || gotRemoved[0] != "script-persisted-1" {
		t.Fatalf("expected persisted script removed after restart when target is untrusted, got %v", gotRemoved)
	}
	if !restored.Load() {
		t.Fatal("expected page restored after restart when target is untrusted")
	}

	// 再次重启 Watcher 3，确认已清理的脚本不会再次出现
	var mu3 sync.Mutex
	w3 := newSessionWatcherWithConfigDir(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu3, configDir)
	if len(w3.newDocScripts["t-restart"]) != 0 {
		t.Fatalf("expected cleared scripts persisted to disk, got %v", w3.newDocScripts["t-restart"])
	}
}

func TestWatcherBeginExitRemovesNewDocScriptsAndDataTargets(t *testing.T) {
	var eventsMu sync.Mutex
	removedByTarget := make(map[string][]string)
	restoredTargets := make(map[string]bool)

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetID := strings.TrimPrefix(r.URL.Path, "/devtools/page/")
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Page.removeScriptToEvaluateOnNewDocument":
				if id, ok := cmd.Params["identifier"].(string); ok {
					eventsMu.Lock()
					removedByTarget[targetID] = append(removedByTarget[targetID], id)
					eventsMu.Unlock()
				}
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				if strings.Contains(expr, "__antigravityZhExitAndRestore") {
					eventsMu.Lock()
					restoredTargets[targetID] = true
					eventsMu.Unlock()
					result["result"] = map[string]interface{}{"value": true}
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()

	debugPort := serverPort(srv)
	mkTarget := func(id, rawURL string) Target {
		return Target{
			ID:                   id,
			Type:                 "page",
			URL:                  rawURL,
			DebugPort:            debugPort,
			WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/%s", debugPort, id),
		}
	}

	configDir := t.TempDir()
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcherWithConfigDir(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu, configDir)
	w.knownTopTargets["caller"] = mkTarget("caller", "https://127.0.0.1:64728/c/1")
	w.knownTopTargets["other"] = mkTarget("other", "https://127.0.0.1:64728/c/2")
	w.knownOtherTargets["splash"] = mkTarget("splash", "data:text/html,<html></html>")
	w.newDocScripts["caller"] = []string{"s-caller"}
	w.newDocScripts["other"] = []string{"s-other"}
	w.newDocScripts["splash"] = []string{"s-splash"}
	w.newDocScripts["stray"] = []string{"s-stray"}
	w.syncPersistedNewDocScripts()

	otherCount, restoredCount, started := w.beginExit("caller")
	if !started || otherCount != 1 || restoredCount != 1 {
		t.Fatalf("beginExit = (%d, %d, %v), want (1, 1, true)", otherCount, restoredCount, started)
	}

	eventsMu.Lock()
	defer eventsMu.Unlock()
	for id, wantScript := range map[string]string{
		"caller": "s-caller",
		"other":  "s-other",
		"splash": "s-splash",
		"stray":  "s-stray",
	} {
		got := removedByTarget[id]
		if len(got) != 1 || got[0] != wantScript {
			t.Fatalf("target %s removed scripts = %v, want [%s]", id, got, wantScript)
		}
	}
	if restoredTargets["caller"] {
		t.Fatal("caller target DOM should be restored by frontend after receiving exit ack, not prematurely via backend")
	}
	for _, id := range []string{"other", "splash", "stray"} {
		if !restoredTargets[id] {
			t.Fatalf("expected target %s restored during beginExit", id)
		}
	}
	if len(w.newDocScripts) != 0 {
		t.Fatalf("expected all newDocScripts cleared on exit, got %v", w.newDocScripts)
	}
}

func TestWatcherRevokesInFlightInjectionWhenTargetNavigatesToUntrusted(t *testing.T) {
	inFlightEntered := make(chan struct{})
	releaseInFlight := make(chan struct{})
	var enteredOnce sync.Once

	var removedMu sync.Mutex
	var removed []string
	var restored atomic.Bool
	var installed atomic.Bool
	var bridgeBindingAdded atomic.Bool

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			var cmd struct {
				ID     int64                  `json:"id"`
				Method string                 `json:"method"`
				Params map[string]interface{} `json:"params"`
			}
			if conn.ReadJSON(&cmd) != nil {
				return
			}
			result := map[string]interface{}{}
			switch cmd.Method {
			case "Runtime.addBinding":
				bridgeBindingAdded.Store(true)
			case "Page.addScriptToEvaluateOnNewDocument":
				result["identifier"] = "script-race"
			case "Page.removeScriptToEvaluateOnNewDocument":
				if id, ok := cmd.Params["identifier"].(string); ok {
					removedMu.Lock()
					removed = append(removed, id)
					removedMu.Unlock()
				}
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "__antigravityZhExitAndRestore"):
					restored.Store(true)
					installed.Store(false)
					result["result"] = map[string]interface{}{"value": true}
				case strings.Contains(expr, "Array.isArray(window.__antigravityZhNewDocScripts)") && cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": []interface{}{"script-race"}}
				case cmd.Params["returnByValue"] == true:
					val := installed.Load() && !strings.Contains(expr, "Cleanup")
					result["result"] = map[string]interface{}{"value": val}
				default:
					// 模拟注入 CDP 调用在途阻塞，等待并发导航事件到达后再返回成功。
					enteredOnce.Do(func() { close(inFlightEntered) })
					<-releaseInFlight
					installed.Store(true)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	w.trustNormalPage = func(_ context.Context, target Target, _ app.Config) bool {
		return strings.Contains(target.URL, ":64728/")
	}

	trustedTarget := Target{
		ID:                   "t-race",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/abc",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-race", debugPort),
	}
	w.injectIfMatch(trustedTarget, trustedTarget.URL, "事件驱动")

	// 等待 ensureTargetInjectedContext 进入 Runtime.evaluate 在途阶段
	<-inFlightEntered

	// 在注入完成前，目标导航到不可信的本地开发页（http://127.0.0.1:8000/）
	// 此时故意不阻塞在 Target.targetInfoChanged 的异步信任检查上，先放行注入模拟“注入恰在失信瞬间完成”的极端竞态。
	w.mu.Lock()
	w.latestTargets["t-race"] = Target{
		ID:                   "t-race",
		Type:                 "page",
		URL:                  "http://127.0.0.1:8000/",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: trustedTarget.WebSocketDebuggerURL,
	}
	w.targetSeq["t-race"]++
	w.mu.Unlock()

	close(releaseInFlight)
	w.wg.Wait()

	if w.injectedSet["t-race"] || w.bridgeSessions["t-race"] != nil || len(w.newDocScripts["t-race"]) != 0 {
		t.Fatalf("in-flight raced target must not stay injected or keep bridge/scripts: injected=%v bridge=%v scripts=%v",
			w.injectedSet["t-race"], w.bridgeSessions["t-race"] != nil, w.newDocScripts["t-race"])
	}
	if bridgeBindingAdded.Load() {
		t.Fatal("bridge binding must never be installed after target navigated to untrusted page mid-injection")
	}
	removedMu.Lock()
	gotRemoved := append([]string(nil), removed...)
	removedMu.Unlock()
	if len(gotRemoved) != 1 || gotRemoved[0] != "script-race" {
		t.Fatalf("expected raced new-document script removed, got %v", gotRemoved)
	}
	if !restored.Load() {
		t.Fatal("expected raced page restored after post-injection revalidation failed")
	}
}
