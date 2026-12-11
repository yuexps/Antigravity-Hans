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
	"time"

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
		{"trusted ipv4 plus untrusted 0.0.0.0 wildcard rejected for 127.0.0.1 url", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "0.0.0.0", Port: pagePort}, Pid: 400})
		}, false},
		{"trusted ipv4 plus untrusted :: wildcard rejected for 127.0.0.1 url", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::", Port: pagePort}, Pid: 400})
		}, false},
		{"trusted ipv4 plus unknown pid 0.0.0.0 wildcard rejected for 127.0.0.1 url", "127.0.0.1", func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "0.0.0.0", Port: pagePort}, Pid: 0})
		}, false},
		{"trusted ::1 plus untrusted 127.0.0.1 listener still allows explicit ::1 url", "::1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::1"
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: pagePort}, Pid: 400})
		}, true},
		{"trusted ::1 plus untrusted 0.0.0.0 wildcard still allows explicit ::1 url", "::1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::1"
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "0.0.0.0", Port: pagePort}, Pid: 400})
		}, true},
		{"trusted ::1 plus untrusted :: wildcard rejected for ::1 url", "::1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			cs[1].Laddr.IP = "::1"
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::", Port: pagePort}, Pid: 400})
		}, false},
		{"second Antigravity instance on ::1 debug port not trusted as current IPv4 debug owner", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[500] = ideAgentProcess{name: cfg.Exe, exe: mainExe}
			ps[501] = ideAgentProcess{parent: 500, name: filepath.Base(serverExe), exe: serverExe}
			cs[1].Pid = 501
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::1", Port: debugPort}, Pid: 500})
		}, false},
		{"current IPv4 debug owner still trusted when second instance binds ::1 debug port", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[500] = ideAgentProcess{name: cfg.Exe, exe: mainExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::1", Port: debugPort}, Pid: 500})
		}, true},
		{"ambiguous two instances on 127.0.0.1 debug port rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[500] = ideAgentProcess{name: cfg.Exe, exe: mainExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: debugPort}, Pid: 500})
		}, false},
		{"ambiguous wildcard listener on debug port rejected", "127.0.0.1", func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
			ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
			return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "0.0.0.0", Port: debugPort}, Pid: 400})
		}, false},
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

func TestNormalAppSSHRemoteWindowTrust(t *testing.T) {
	root := t.TempDir()
	cfg := app.DefaultNormal()
	var mainExe string
	if app.IsMac {
		mainExe = filepath.Join(root, "Antigravity.app", "Contents", "MacOS", cfg.Exe)
	} else {
		mainExe = filepath.Join(root, "Antigravity", cfg.Exe)
	}
	sshName := "ssh"
	if app.IsWindows {
		sshName += ".exe"
	}
	sshExe := filepath.Join(root, "usr", "bin", sshName)
	nodeExe := filepath.Join(root, "nodejs", "node.exe")
	for _, p := range []string{mainExe, sshExe, nodeExe} {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("test executable"), 0600); err != nil {
			t.Fatal(err)
		}
	}

	const debugPort, remotePort, socksPort = 58321, 64728, 54321
	baseCmdline := []string{
		sshExe,
		"-T",
		"-D", "127.0.0.1:" + strconv.Itoa(socksPort),
		"-o", "ExitOnForwardFailure=yes",
		"-o", "RemoteCommand=none",
		"-o", "ControlMaster=no",
		"-o", "ControlPath=none",
		"--",
		"devbox",
		"sh",
		"-s",
	}
	baseConnections := []procnet.ConnectionStat{
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: debugPort}, Pid: 100},
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: socksPort}, Pid: 300},
	}
	baseProcesses := map[int32]ideAgentProcess{
		100: {name: cfg.Exe, exe: mainExe},
		200: {parent: 100, name: cfg.Exe, exe: mainExe},
		300: {parent: 100, name: sshName, exe: sshExe, cmdline: baseCmdline},
	}

	tests := []struct {
		name   string
		url    string
		change func([]procnet.ConnectionStat, map[int32]ideAgentProcess) []procnet.ConnectionStat
		want   bool
	}{
		{
			name: "trusted SSH remote window",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			want: true,
		},
		{
			name: "trusted SSH tunnel via helper child with -F and compact flags",
			url:  fmt.Sprintf("https://127.0.0.1:%d/c/abc", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[300] = ideAgentProcess{
					parent: 200,
					name:   sshName,
					exe:    sshExe,
					cmdline: []string{
						sshExe,
						"-F", "/tmp/-T",
						"-T",
						"-D127.0.0.1:" + strconv.Itoa(socksPort),
						"-oRemoteCommand=none",
						"-oControlMaster=no",
						"-oControlPath=none",
						"--",
						"devbox",
						"sh",
						"-s",
					},
				}
				return cs
			},
			want: true,
		},
		{
			name: "trusted SSH tunnel on ipv4-mapped loopback listener",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
				cs[1].Laddr.IP = "::ffff:127.0.0.1"
				return cs
			},
			want: true,
		},
		{
			name: "http scheme rejected for SSH remote window",
			url:  fmt.Sprintf("http://127.0.0.1:%d/", remotePort),
			want: false,
		},
		{
			name: "localhost host rejected for SSH remote window",
			url:  fmt.Sprintf("https://localhost:%d/", remotePort),
			want: false,
		},
		{
			name: "ipv6 loopback host rejected for SSH remote window",
			url:  fmt.Sprintf("https://[::1]:%d/", remotePort),
			want: false,
		},
		{
			name: "implicit https port rejected for SSH remote window",
			url:  "https://127.0.0.1/",
			want: false,
		},
		{
			name: "untrusted local 127.0.0.1 listener on remote port rejected even with SSH tunnel",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
				return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: remotePort}, Pid: 400})
			},
			want: false,
		},
		{
			name: "untrusted local 0.0.0.0 listener on remote port rejected even with SSH tunnel",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
				return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "0.0.0.0", Port: remotePort}, Pid: 400})
			},
			want: false,
		},
		{
			name: "untrusted local :: listener on remote port rejected even with SSH tunnel",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
				return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::", Port: remotePort}, Pid: 400})
			},
			want: false,
		},
		{
			name: "manual user ssh -D missing Antigravity control options rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.cmdline = []string{sshExe, "-D", "127.0.0.1:" + strconv.Itoa(socksPort), "devbox"}
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "spoofed options after -- rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.cmdline = []string{
					sshExe,
					"-D", "127.0.0.1:" + strconv.Itoa(socksPort),
					"--",
					"devbox",
					"-T",
					"-o", "RemoteCommand=none",
					"-o", "ControlMaster=no",
					"-o", "ControlPath=none",
				}
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "non-ssh executable with spoofed cmdline rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.name = "node.exe"
				p.exe = nodeExe
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "ssh under unrelated parent pid rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.parent = 999
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "mismatched -D port in cmdline rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.cmdline = []string{
					sshExe,
					"-T",
					"-D", "127.0.0.1:" + strconv.Itoa(socksPort+1),
					"-o", "RemoteCommand=none",
					"-o", "ControlMaster=no",
					"-o", "ControlPath=none",
					"--",
					"devbox",
					"sh",
					"-s",
				}
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "0.0.0.0 tunnel listener rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
				cs[1].Laddr.IP = "0.0.0.0"
				return cs
			},
			want: false,
		},
		{
			name: "conflicting wildcard listener on socksPort rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
				return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "::", Port: socksPort}, Pid: 400})
			},
			want: false,
		},
		{
			name: "missing SSH tunnel rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
				return cs[:1]
			},
			want: false,
		},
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
			ep, ok := normalAppPageEndpoint(Target{Type: "page", URL: tt.url})
			if !ok {
				t.Fatalf("normalAppPageEndpoint(%q) failed", tt.url)
			}
			if got := trustedNormalAppPageOwner(connections, ep, debugPort, "", cfg, lookup); got != tt.want {
				t.Fatalf("trustedNormalAppPageOwner(%+v) = %v, want %v", ep, got, tt.want)
			}
		})
	}
}

func TestNormalAppWSLRemoteWindowTrust(t *testing.T) {
	root := t.TempDir()
	cfg := app.DefaultNormal()
	var mainExe string
	if app.IsMac {
		mainExe = filepath.Join(root, "Antigravity.app", "Contents", "MacOS", cfg.Exe)
	} else {
		mainExe = filepath.Join(root, "Antigravity", cfg.Exe)
	}

	system32Dir := filepath.Join(root, "Windows", "System32")
	lxssDir := filepath.Join(system32Dir, "lxss")
	wslProgramDir := filepath.Join(root, "Program Files", "WSL")
	windowsAppsDir := filepath.Join(root, "Program Files", "WindowsApps")
	storeWSLDir := filepath.Join(windowsAppsDir, "MicrosoftCorporationII.WindowsSubsystemForLinux_2.4.12.0_x64__8wekyb3d8bbwe")
	evilAppDir := filepath.Join(windowsAppsDir, "EvilApp_1.0")
	localWindowsAppsDir := filepath.Join(root, "Users", "alice", "AppData", "Local", "Microsoft", "WindowsApps")

	wslExe := filepath.Join(system32Dir, "wsl.exe")
	localAliasWslExe := filepath.Join(localWindowsAppsDir, "wsl.exe")
	localAliasRelayExe := filepath.Join(localWindowsAppsDir, "wslrelay.exe")
	wslRelayExe := filepath.Join(wslProgramDir, "wslrelay.exe")
	storeRelayExe := filepath.Join(storeWSLDir, "wslrelay.exe")
	evilRelayExe := filepath.Join(evilAppDir, "wslrelay.exe")
	tempRelayExe := filepath.Join(root, "Temp", "wslrelay.exe")
	tempWslExe := filepath.Join(root, "Temp", "wsl.exe")
	nodeExe := filepath.Join(root, "nodejs", "node.exe")
	wsl1LSExe := filepath.Join(root, "wsl1", "language_server")

	for _, p := range []string{
		mainExe, wslExe, localAliasWslExe, localAliasRelayExe,
		wslRelayExe, storeRelayExe, evilRelayExe, tempRelayExe, tempWslExe, nodeExe, wsl1LSExe,
	} {
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("test executable"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(lxssDir, 0700); err != nil {
		t.Fatal(err)
	}

	trustRoots := []string{system32Dir, lxssDir, wslProgramDir, windowsAppsDir, localWindowsAppsDir}

	const debugPort, remotePort = 58321, 64728
	baseWSLCmdline := []string{
		wslExe,
		"-d", "Ubuntu",
		"--exec", "sh", "-c",
		`eval "$AGY_WSL_ENV_EXPORTS"; unset AGY_WSL_ENV_EXPORTS; ANTIGRAVITY_VSCODE_HOST=1 exec "$HOME/.antigravity-server/bin/2.39.0/language_server" "$@"`,
		"sh",
		"--standalone",
		"--override_ide_name", "antigravity",
		"--subclient_type", "hub",
		"--https_server_port", "0",
		"--enable_sidecars",
		"--exit_on_stdin_close",
	}
	baseConnections := []procnet.ConnectionStat{
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: debugPort}, Pid: 100},
		{Status: "LISTEN", Laddr: procnet.Addr{IP: "127.0.0.1", Port: remotePort}, Pid: 400},
	}
	baseProcesses := map[int32]ideAgentProcess{
		100: {name: cfg.Exe, exe: mainExe},
		200: {parent: 100, name: cfg.Exe, exe: mainExe},
		300: {parent: 100, name: "wsl.exe", exe: wslExe, cmdline: baseWSLCmdline},
		400: {parent: 1, name: "wslrelay.exe", exe: wslRelayExe},
	}

	tests := []struct {
		name   string
		url    string
		change func([]procnet.ConnectionStat, map[int32]ideAgentProcess) []procnet.ConnectionStat
		want   bool
	}{
		{
			name: "trusted WSL2 NAT mode wslrelay under Program Files WSL",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			want: true,
		},
		{
			name: "trusted WSL2 Store WindowsApps wslrelay",
			url:  fmt.Sprintf("https://127.0.0.1:%d/c/abc", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "wslrelay.exe", exe: storeRelayExe}
				return cs
			},
			want: true,
		},
		{
			name: "trusted WSL2 elevated wslservice with unreadable exe",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "wslservice.exe", exe: ""}
				return cs
			},
			want: true,
		},
		{
			name: "trusted WSL2 mirrored mode System PID 4",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				delete(ps, 400)
				ps[4] = ideAgentProcess{name: "System"}
				cs[1].Pid = 4
				return cs
			},
			want: true,
		},
		{
			name: "trusted WSL2 mirrored mode with no local listener on port",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, _ map[int32]ideAgentProcess) []procnet.ConnectionStat {
				return cs[:1]
			},
			want: true,
		},
		{
			name: "trusted WSL1 language_server child of verified wsl.exe",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 300, name: "language_server", exe: wsl1LSExe}
				return cs
			},
			want: true,
		},
		{
			name: "trusted wsl.exe via local AppData WindowsApps alias",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.parent = 200
				p.exe = localAliasWslExe
				ps[300] = p
				return cs
			},
			want: true,
		},
		{
			name: "http scheme rejected for WSL remote window",
			url:  fmt.Sprintf("http://127.0.0.1:%d/", remotePort),
			want: false,
		},
		{
			name: "localhost host rejected for WSL remote window",
			url:  fmt.Sprintf("https://localhost:%d/", remotePort),
			want: false,
		},
		{
			name: "ipv6 loopback host rejected for WSL remote window",
			url:  fmt.Sprintf("https://[::1]:%d/", remotePort),
			want: false,
		},
		{
			name: "implicit https port rejected for WSL remote window",
			url:  "https://127.0.0.1/",
			want: false,
		},
		{
			name: "local node.exe on 127.0.0.1 rejected even with active WSL server",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
				return cs
			},
			want: false,
		},
		{
			name: "local node.exe on 0.0.0.0 rejected even with active WSL server",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[500] = ideAgentProcess{parent: 1, name: "node.exe", exe: nodeExe}
				return append(cs, procnet.ConnectionStat{Status: "LISTEN", Laddr: procnet.Addr{IP: "0.0.0.0", Port: remotePort}, Pid: 500})
			},
			want: false,
		},
		{
			name: "spoofed wslrelay outside WSL roots rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "wslrelay.exe", exe: tempRelayExe}
				return cs
			},
			want: false,
		},
		{
			name: "wslrelay inside local AppData WindowsApps rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "wslrelay.exe", exe: localAliasRelayExe}
				return cs
			},
			want: false,
		},
		{
			name: "non-WSL WindowsApps package wslrelay rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				ps[400] = ideAgentProcess{parent: 1, name: "wslrelay.exe", exe: evilRelayExe}
				return cs
			},
			want: false,
		},
		{
			name: "spoofed wsl.exe outside WSL roots rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.exe = tempWslExe
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "manual user wsl.exe terminal missing bootstrap cmdline rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.cmdline = []string{wslExe, "-d", "Ubuntu"}
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "wsl.exe under unrelated parent PID rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				p := ps[300]
				p.parent = 999
				ps[300] = p
				return cs
			},
			want: false,
		},
		{
			name: "missing wsl.exe process rejected",
			url:  fmt.Sprintf("https://127.0.0.1:%d/", remotePort),
			change: func(cs []procnet.ConnectionStat, ps map[int32]ideAgentProcess) []procnet.ConnectionStat {
				delete(ps, 300)
				return cs
			},
			want: false,
		},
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
			listProcesses := func() []wslProcessCandidate {
				candidates := make([]wslProcessCandidate, 0, len(processes))
				for pid, p := range processes {
					candidates = append(candidates, wslProcessCandidate{pid: pid, name: p.name})
				}
				return candidates
			}
			ep, ok := normalAppPageEndpoint(Target{Type: "page", URL: tt.url})
			if !ok {
				t.Fatalf("normalAppPageEndpoint(%q) failed", tt.url)
			}
			opts := wslTrustOptions{
				enabled:       true,
				roots:         trustRoots,
				listProcesses: listProcesses,
			}
			if got := trustedNormalAppPageOwnerWith(connections, ep, debugPort, "", cfg, lookup, opts); got != tt.want {
				t.Fatalf("trustedNormalAppPageOwnerWith(%+v) = %v, want %v", ep, got, tt.want)
			}
		})
	}
}

func TestWSLTrustPrefiltersNonWSLProcesses(t *testing.T) {
	root := t.TempDir()
	cfg := app.DefaultNormal()
	var mainExe string
	if app.IsMac {
		mainExe = filepath.Join(root, "Antigravity.app", "Contents", "MacOS", cfg.Exe)
	} else {
		mainExe = filepath.Join(root, "Antigravity", cfg.Exe)
	}
	system32Dir := filepath.Join(root, "Windows", "System32")
	wslExe := filepath.Join(system32Dir, "wsl.exe")
	for _, p := range []string{mainExe, wslExe} {
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("bin"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	cmdline := []string{
		wslExe,
		"-d", "Ubuntu",
		"--exec", "sh", "-c",
		`ANTIGRAVITY_VSCODE_HOST=1 exec "$HOME/.antigravity-server/bin/2.39.0/language_server" "$@"`,
		"sh",
		"--standalone",
		"--override_ide_name", "antigravity",
		"--subclient_type", "hub",
		"--enable_sidecars",
		"--exit_on_stdin_close",
	}
	processes := map[int32]ideAgentProcess{
		100: {name: cfg.Exe, exe: mainExe},
		300: {parent: 100, name: "wsl.exe", exe: wslExe, cmdline: cmdline},
		400: {parent: 100, name: "notepad.exe", exe: wslExe, cmdline: cmdline},
	}
	inspected := map[int32]int{}
	lookup := func(pid int32) (ideAgentProcess, bool) {
		inspected[pid]++
		p, ok := processes[pid]
		return p, ok
	}
	candidates := []wslProcessCandidate{
		{pid: 100, name: cfg.Exe},
		{pid: 300, name: "wsl.exe"},
		{pid: 400, name: "notepad.exe"},
	}
	opts := wslTrustOptions{
		enabled:       true,
		roots:         []string{system32Dir},
		listProcesses: func() []wslProcessCandidate { return candidates },
	}

	matched := findTrustedNormalAppWSLServers(100, opts, lookup)
	if len(matched) != 1 || !matched[300] {
		t.Fatalf("matched = %v, want only pid 300", matched)
	}
	if inspected[400] != 0 {
		t.Fatalf("非 WSL 名称的进程被读取了 %d 次，预筛失效", inspected[400])
	}
}

func TestInjectionSkipsChromiumErrorDocument(t *testing.T) {
	var mutated atomic.Bool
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
			if cmd.Method == "Runtime.evaluate" {
				expression, _ := cmd.Params["expression"].(string)
				if strings.Contains(expression, "location.href") {
					result["result"] = map[string]interface{}{"value": "chrome-error://chromewebdata/"}
				} else if cmd.Params["returnByValue"] == true {
					result["result"] = map[string]interface{}{"value": false}
				} else {
					mutated.Store(true)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer s.Close()

	target := Target{ID: "err", DebugPort: serverPort(s), WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/err", serverPort(s))}
	ok, permanent, err := EnsureTargetInjected(target, string(resources.OverlayJS))
	if ok || !permanent || err == nil || !strings.Contains(err.Error(), "加载失败") {
		t.Fatalf("加载失败页必须永久跳过: ok=%v permanent=%v err=%v", ok, permanent, err)
	}
	if mutated.Load() {
		t.Fatal("加载失败页不应执行注入脚本")
	}
}

type fakeDirFileInfo struct {
	name  string
	isDir bool
	id    string
}

func (f fakeDirFileInfo) Name() string { return f.name }
func (f fakeDirFileInfo) Size() int64  { return 0 }
func (f fakeDirFileInfo) Mode() os.FileMode {
	if f.isDir {
		return os.ModeDir | 0o755
	}
	return 0o644
}
func (f fakeDirFileInfo) ModTime() time.Time { return time.Time{} }
func (f fakeDirFileInfo) IsDir() bool        { return f.isDir }
func (f fakeDirFileInfo) Sys() interface{}   { return f.id }

func TestNormalAppInstallRootAndPathWithinDir(t *testing.T) {
	root := t.TempDir()
	macBundleContents := filepath.Join(root, "Antigravity.app", "Contents")
	macMain := filepath.Join(macBundleContents, "MacOS", "Antigravity")
	macServer := filepath.Join(macBundleContents, "Resources", "bin", "language_server")
	extNode := filepath.Join(root, "usr", "local", "bin", "node")
	flatRoot := filepath.Join(root, "Antigravity")
	flatMain := filepath.Join(flatRoot, "antigravity")
	flatServer := filepath.Join(flatRoot, "resources", "bin", "language_server")
	siblingNode := filepath.Join(root, "Antigravity-Other", "node")
	for _, f := range []string{macMain, macServer, extNode, flatMain, flatServer, siblingNode} {
		if err := os.MkdirAll(filepath.Dir(f), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte("bin"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	if got := normalAppInstallRoot(macMain); !safeio.SamePath(got, macBundleContents) {
		t.Fatalf("macOS installRoot = %q, want %q", got, macBundleContents)
	}
	if !pathWithinDir(macServer, macBundleContents) {
		t.Fatalf("bundled macOS language_server should be within %q", macBundleContents)
	}
	if pathWithinDir(extNode, macBundleContents) {
		t.Fatal("external binary must not match macOS installRoot")
	}

	if got := normalAppInstallRoot(flatMain + " (deleted)"); !safeio.SamePath(got, flatRoot) {
		t.Fatalf("flat installRoot with (deleted) = %q, want %q", got, flatRoot)
	}
	if !pathWithinDir(flatServer, flatRoot) {
		t.Fatal("bundled language_server should be within flatRoot")
	}
	if pathWithinDir(siblingNode, flatRoot) {
		t.Fatal("prefix-colliding sibling dir must not match flatRoot")
	}
	if pathWithinDir(flatRoot, flatRoot) {
		t.Fatal("root directory itself must not match as a child file")
	}

	// 大小写敏感目录场景（通过文件系统身份比对）：仅大小写不同的兄弟目录必须被拒绝。
	caseParent := filepath.Join(root, "case-parent")
	upperDir := filepath.Join(caseParent, "Antigravity")
	lowerDir := filepath.Join(caseParent, "antigravity")
	lowerExe := filepath.Join(lowerDir, "server.exe")
	upperExe := filepath.Join(upperDir, "resources", "language_server.exe")
	nodes := map[string]fakeDirFileInfo{
		filepath.Clean(caseParent):             {name: "case-parent", isDir: true, id: "id-parent"},
		filepath.Clean(upperDir):               {name: "Antigravity", isDir: true, id: "id-upper"},
		filepath.Clean(filepath.Dir(upperExe)): {name: "resources", isDir: true, id: "id-upper-res"},
		filepath.Clean(upperExe):               {name: "language_server.exe", isDir: false, id: "id-upper-exe"},
		filepath.Clean(lowerDir):               {name: "antigravity", isDir: true, id: "id-lower"},
		filepath.Clean(lowerExe):               {name: "server.exe", isDir: false, id: "id-lower-exe"},
	}
	fakeStat := func(p string) (os.FileInfo, error) {
		info, ok := nodes[filepath.Clean(p)]
		if !ok {
			return nil, os.ErrNotExist
		}
		return info, nil
	}
	fakeSame := func(a, b os.FileInfo) bool {
		return a.Sys() == b.Sys()
	}
	if !pathWithinDirWith(upperExe, upperDir, fakeStat, fakeSame) {
		t.Fatal("expected binary inside matching-identity install root accepted")
	}
	if pathWithinDirWith(lowerExe, upperDir, fakeStat, fakeSame) {
		t.Fatal("case-different sibling directory with distinct filesystem identity must be rejected")
	}

	// 在原生支持大小写敏感目录的真实文件系统（Linux，或开启了 NTFS 大小写敏感的 Windows）上再做实盘验证。
	realCaseParent := filepath.Join(root, "real-case-parent")
	if err := os.MkdirAll(realCaseParent, 0o700); err != nil {
		t.Fatal(err)
	}
	if app.IsWindows {
		_ = exec.Command("fsutil", "file", "setCaseSensitiveInfo", realCaseParent, "enable").Run()
	}
	realUpper := filepath.Join(realCaseParent, "Antigravity")
	realLower := filepath.Join(realCaseParent, "antigravity")
	if err := os.MkdirAll(realUpper, 0o700); err != nil {
		t.Fatal(err)
	}
	_ = os.MkdirAll(realLower, 0o700)
	uInfo, uErr := os.Stat(realUpper)
	lInfo, lErr := os.Stat(realLower)
	if uErr == nil && lErr == nil && !os.SameFile(uInfo, lInfo) {
		realLowerExe := filepath.Join(realLower, "evil")
		if err := os.WriteFile(realLowerExe, []byte("evil"), 0o600); err != nil {
			t.Fatal(err)
		}
		if pathWithinDir(realLowerExe, realUpper) {
			t.Fatal("real case-sensitive sibling directory must not pass pathWithinDir")
		}
	}
}

func TestWatcherRevokesBridgeAndRestoresWithoutSessionScopedNewDocScripts(t *testing.T) {
	var sessionCount atomic.Int32
	var addNewDocCount atomic.Int32
	var restored atomic.Bool
	var installed atomic.Bool

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		sessionCount.Add(1)
		// 每个 CDP WebSocket 会话维护独立的新文档脚本注册表，模拟 Chromium PageHandler 语义。
		sessionScripts := make(map[string]bool)
		nextID := 0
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
				addNewDocCount.Add(1)
				nextID++
				id := fmt.Sprintf("sess-%d", nextID)
				sessionScripts[id] = true
				result["identifier"] = id
			case "Page.removeScriptToEvaluateOnNewDocument":
				if id, ok := cmd.Params["identifier"].(string); ok {
					delete(sessionScripts, id)
				}
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "__antigravityZhExitAndRestore"):
					restored.Store(true)
					installed.Store(false)
					result["result"] = map[string]interface{}{"value": "restored"}
				case strings.Contains(expr, "location.href") && cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": "https://127.0.0.1:64728/c/abc"}
				case cmd.Params["returnByValue"] == true:
					value := !strings.Contains(expr, "Cleanup") && installed.Load()
					result["result"] = map[string]interface{}{"value": value}
				default:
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
	target := Target{
		ID:                   "t1",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/abc",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t1", debugPort),
	}

	// 1. 桌面回环页绝不应在短连接上注册 Page.addScriptToEvaluateOnNewDocument（防止跨会话不可撤销残留）
	res, err := ensureTargetInjectedWithOptions(context.Background(), target, "/* overlay */", injectOptions{persistNewDoc: false})
	if err != nil || !res.injected {
		t.Fatalf("ensureTargetInjectedWithOptions failed: res=%+v err=%v", res, err)
	}
	if addNewDocCount.Load() != 0 {
		t.Fatalf("expected 0 Page.addScriptToEvaluateOnNewDocument registrations for watcher injection, got %d", addNewDocCount.Load())
	}

	// 2. 目标导航到非候选外部网站时，Target.targetInfoChanged 必须立即取消桥接、清空状态并恢复原文
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	sessCtx, sessCancel := context.WithCancel(context.Background())
	w.injectedSet["t1"] = true
	w.knownTopTargets["t1"] = target
	w.latestTargets["t1"] = target
	w.bridgeSessions["t1"] = &bridgeSession{cancel: sessCancel, authorizedOrigin: "https://127.0.0.1:64728"}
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
	if w.injectedSet["t1"] || w.knownTopTargets["t1"].ID != "" || w.bridgeSessions["t1"] != nil || len(w.pendingRestores) != 0 {
		t.Fatalf("tracked target state and pending restores must be cleared after confirmed restore: injected=%v knownTop=%+v bridge=%v pending=%+v restored=%v sessions=%d",
			w.injectedSet["t1"], w.knownTopTargets["t1"], w.bridgeSessions["t1"] != nil, w.pendingRestores, restored.Load(), sessionCount.Load())
	}
	if !restored.Load() {
		t.Fatal("expected restoreTargetExpression evaluated on revoked target")
	}

	// 3. 目标仍为回环 URL 但端口失去信任时，verifyInjectedTarget 必须撤销桥接并恢复原文
	sessCtx2, sessCancel2 := context.WithCancel(context.Background())
	untrusted := target
	untrusted.URL = "http://127.0.0.1:1/"
	w.injectedSet["t1"] = true
	w.knownTopTargets["t1"] = untrusted
	w.latestTargets["t1"] = untrusted
	w.bridgeSessions["t1"] = &bridgeSession{cancel: sessCancel2, authorizedOrigin: "http://127.0.0.1:1"}
	seq := w.targetSeq["t1"]
	restored.Store(false)

	w.verifyInjectedTarget(untrusted, 0, seq)

	if sessCtx2.Err() == nil {
		t.Fatal("bridge session must be cancelled when trust is revoked in verifyInjectedTarget")
	}
	if w.injectedSet["t1"] || w.knownTopTargets["t1"].ID != "" || w.bridgeSessions["t1"] != nil {
		t.Fatal("tracked target state must be cleared when trust is revoked")
	}
	if !restored.Load() {
		t.Fatal("expected restoreTargetExpression evaluated when trust is revoked")
	}
}

func TestBridgeSessionScopedToVerifiedExecutionContextAndRevokedOnDataNav(t *testing.T) {
	var bindingCtxIDsMu sync.Mutex
	var bindingCtxIDs []int64
	var resolvedCtxIDsMu sync.Mutex
	var resolvedCtxIDs []int64
	var resolvedReqIDs []string
	var installedInCtx2 atomic.Bool

	bridgeAuthorized1 := make(chan struct{})
	bridgeAuthorized2 := make(chan struct{})
	var auth1Once, auth2Once sync.Once
	triggerFrameNav := make(chan struct{})
	triggerReloadCtx2 := make(chan struct{})
	sendUnauthorizedBinding := make(chan struct{})
	sendAuthorizedBinding := make(chan struct{})
	sendStaleBindingAfterNav := make(chan struct{})
	var currentHref atomic.Value
	currentHref.Store("https://127.0.0.1:64728/c/1")

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var writeMu sync.Mutex
		writeJSON := func(v interface{}) error {
			writeMu.Lock()
			defer writeMu.Unlock()
			return conn.WriteJSON(v)
		}

		go func() {
			select {
			case <-sendUnauthorizedBinding:
				// 模拟 iframe / 未授权上下文 (ctx 99) 调用桥接
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.bindingCalled",
					"params": map[string]interface{}{
						"name":               bridgeBindingName,
						"payload":            `{"id":"unauth-1","action":"getStatus"}`,
						"executionContextId": 99,
					},
				})
			case <-r.Context().Done():
				return
			}
			select {
			case <-sendAuthorizedBinding:
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.bindingCalled",
					"params": map[string]interface{}{
						"name":               bridgeBindingName,
						"payload":            `{"id":"auth-1","action":"getStatus"}`,
						"executionContextId": 1,
					},
				})
			case <-r.Context().Done():
				return
			}
			select {
			case <-triggerFrameNav:
				_ = writeJSON(map[string]interface{}{
					"method": "Page.frameNavigated",
					"params": map[string]interface{}{
						"frame": map[string]interface{}{"id": "MAIN-FRAME", "url": "https://127.0.0.1:64728/c/2"},
					},
				})
			case <-r.Context().Done():
				return
			}
			select {
			case <-sendStaleBindingAfterNav:
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.bindingCalled",
					"params": map[string]interface{}{
						"name":               bridgeBindingName,
						"payload":            `{"id":"stale-after-nav","action":"getStatus"}`,
						"executionContextId": 1,
					},
				})
			case <-r.Context().Done():
				return
			}
			select {
			case <-triggerReloadCtx2:
				currentHref.Store("https://127.0.0.1:64728/c/2")
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextsCleared",
					"params": map[string]interface{}{},
				})
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      2,
							"origin":  "https://127.0.0.1:64728",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "MAIN-FRAME"},
						},
					},
				})
			case <-r.Context().Done():
				return
			}
		}()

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
			case "Page.getFrameTree":
				result["frameTree"] = map[string]interface{}{
					"frame": map[string]interface{}{"id": "MAIN-FRAME", "url": currentHref.Load().(string)},
				}
			case "Runtime.enable":
				// 模拟真实 Chromium：同步回放主帧默认上下文与一个子 iframe 上下文
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      99,
							"origin":  "http://127.0.0.1:8000",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "IFRAME-99"},
						},
					},
				})
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      1,
							"origin":  "https://127.0.0.1:64728",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "MAIN-FRAME"},
						},
					},
				})
			case "Runtime.addBinding":
				if id, ok := parseCDPInt64(cmd.Params["executionContextId"]); ok {
					bindingCtxIDsMu.Lock()
					bindingCtxIDs = append(bindingCtxIDs, id)
					bindingCtxIDsMu.Unlock()
				}
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				ctxID, _ := parseCDPInt64(cmd.Params["contextId"])
				switch {
				case strings.Contains(expr, "location.href"):
					result["result"] = map[string]interface{}{"value": currentHref.Load().(string)}
				case strings.Contains(expr, "__antigravityHansBridgeAvailable"):
					if ctxID == 1 {
						auth1Once.Do(func() { close(bridgeAuthorized1) })
					} else if ctxID == 2 {
						auth2Once.Do(func() { close(bridgeAuthorized2) })
					}
				case strings.Contains(expr, "__antigravityHansBridgeResolve"):
					resolvedCtxIDsMu.Lock()
					resolvedCtxIDs = append(resolvedCtxIDs, ctxID)
					resolvedReqIDs = append(resolvedReqIDs, expr)
					resolvedCtxIDsMu.Unlock()
				case cmd.Params["returnByValue"] == true:
					val := ctxID == 1 || (ctxID == 2 && installedInCtx2.Load())
					result["result"] = map[string]interface{}{"value": val}
				default:
					if ctxID == 2 {
						installedInCtx2.Store(true)
					}
				}
			}
			if writeJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	defer func() {
		w.cancel()
		w.wg.Wait()
	}()
	w.trustNormalPage = func(_ context.Context, target Target, _ app.Config) bool {
		return strings.Contains(target.URL, ":64728/")
	}
	target := Target{
		ID:                   "t-bridge",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/1",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-bridge", debugPort),
	}
	w.injectedSet["t-bridge"] = true
	w.latestTargets["t-bridge"] = target
	w.startBridgeSession(target, 0)

	select {
	case <-bridgeAuthorized1:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for bridge authorization on context 1")
	}

	// 发送未授权 iframe 上下文 (ctx 99) 请求，随后发送已授权上下文 (ctx 1) 请求
	close(sendUnauthorizedBinding)
	close(sendAuthorizedBinding)

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		resolvedCtxIDsMu.Lock()
		n := len(resolvedReqIDs)
		resolvedCtxIDsMu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	resolvedCtxIDsMu.Lock()
	if len(resolvedReqIDs) != 1 || resolvedCtxIDs[0] != 1 || !strings.Contains(resolvedReqIDs[0], `"auth-1"`) {
		t.Fatalf("expected only authorized ctx 1 resolved, got ctxs=%v exprs=%v", resolvedCtxIDs, resolvedReqIDs)
	}
	resolvedCtxIDsMu.Unlock()

	// 触发主帧导航 -> 立即吊销 ctx 1 授权 -> 之后来自 ctx 1 的请求必须被忽略
	close(triggerFrameNav)
	time.Sleep(30 * time.Millisecond)
	close(sendStaleBindingAfterNav)
	time.Sleep(30 * time.Millisecond)

	// 模拟同源可信刷新产生新上下文 ctx 2 -> 应自动在新上下文重新核验、重新注入并授权 ctx 2
	close(triggerReloadCtx2)
	select {
	case <-bridgeAuthorized2:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for re-injection & re-authorization on reloaded context 2")
	}
	if !installedInCtx2.Load() {
		t.Fatal("expected overlay re-injected into reloaded trusted context 2")
	}
	resolvedCtxIDsMu.Lock()
	for _, expr := range resolvedReqIDs {
		if strings.Contains(expr, "unauth-1") || strings.Contains(expr, "stale-after-nav") {
			t.Fatalf("unauthorized or post-navigation binding was erroneously resolved: %s", expr)
		}
	}
	resolvedCtxIDsMu.Unlock()

	bindingCtxIDsMu.Lock()
	if len(bindingCtxIDs) < 2 || bindingCtxIDs[0] != 1 || bindingCtxIDs[1] != 2 {
		t.Fatalf("expected Runtime.addBinding scoped to [1, 2], got %v", bindingCtxIDs)
	}
	bindingCtxIDsMu.Unlock()

	// 主窗口导航到 data:text/html 时必须立即同步吊销桥接会话
	w.mu.Lock()
	sessBeforeData := w.bridgeSessions["t-bridge"]
	w.mu.Unlock()
	if sessBeforeData == nil {
		t.Fatal("expected active bridge session before data: navigation")
	}
	dataNav, _ := json.Marshal(map[string]interface{}{
		"method": "Target.targetInfoChanged",
		"params": map[string]interface{}{
			"targetInfo": map[string]interface{}{
				"targetId": "t-bridge",
				"type":     "page",
				"title":    "Splash",
				"url":      "data:text/html,<html></html>",
			},
		},
	})
	w.handleNotification(dataNav)
	w.mu.Lock()
	sessAfterData := w.bridgeSessions["t-bridge"]
	w.mu.Unlock()
	if sessAfterData != nil || sessBeforeData.isAuthorized(2) {
		t.Fatal("bridge session must be immediately revoked and removed when navigating to data:text/html")
	}
}

func TestWatcherIgnoresStaleAsyncNavCallbacksAndStaleInspectSnapshots(t *testing.T) {
	nav1Entered := make(chan struct{})
	releaseNav1 := make(chan struct{})
	var nav1Once sync.Once

	var restored atomic.Bool
	var injectedURLsMu sync.Mutex
	var injectedURLs []string
	var listEntered = make(chan struct{})
	var releaseList = make(chan struct{})
	var listOnce sync.Once

	upgrader := websocket.Upgrader{}
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/json/list" {
			listOnce.Do(func() { close(listEntered) })
			select {
			case <-releaseList:
			case <-r.Context().Done():
				return
			}
			_ = json.NewEncoder(w).Encode([]Target{{
				ID:                   "t-snap",
				Type:                 "page",
				URL:                  "https://127.0.0.1:64728/old-snapshot",
				WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-snap", serverPort(srv)),
			}})
			return
		}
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
			if cmd.Method == "Runtime.evaluate" {
				expr, _ := cmd.Params["expression"].(string)
				if strings.Contains(expr, "__antigravityZhExitAndRestore") {
					restored.Store(true)
					result["result"] = map[string]interface{}{"value": "restored"}
				} else if cmd.Params["returnByValue"] == true {
					result["result"] = map[string]interface{}{"value": false}
				} else {
					injectedURLsMu.Lock()
					injectedURLs = append(injectedURLs, r.URL.Path)
					injectedURLsMu.Unlock()
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	var relNav1Once, relListOnce sync.Once
	defer func() {
		relNav1Once.Do(func() { close(releaseNav1) })
		relListOnce.Do(func() { close(releaseList) })
	}()

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	w.trustNormalPage = func(_ context.Context, target Target, _ app.Config) bool {
		if strings.Contains(target.URL, ":8000/") {
			nav1Once.Do(func() { close(nav1Entered) })
			<-releaseNav1
			return false
		}
		return strings.Contains(target.URL, ":64728/")
	}

	// A. 过期异步回调不得覆盖较新导航或误撤销新目标
	w.injectedSet["t-nav"] = true
	w.latestTargets["t-nav"] = Target{ID: "t-nav", Type: "page", URL: "https://127.0.0.1:64728/c/init", DebugPort: debugPort}
	nav1, _ := json.Marshal(map[string]interface{}{
		"method": "Target.targetInfoChanged",
		"params": map[string]interface{}{"targetInfo": map[string]interface{}{"targetId": "t-nav", "type": "page", "url": "http://127.0.0.1:8000/stale"}},
	})
	w.handleNotification(nav1)

	select {
	case <-nav1Entered:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for nav1 trust check")
	}

	// 在 nav1 异步检查返回之前，目标已切回新的可信导航 nav2 并处于已注入状态
	nav2, _ := json.Marshal(map[string]interface{}{
		"method": "Target.targetInfoChanged",
		"params": map[string]interface{}{"targetInfo": map[string]interface{}{"targetId": "t-nav", "type": "page", "url": "https://127.0.0.1:64728/c/newer"}},
	})
	w.handleNotification(nav2)
	w.mu.Lock()
	w.injectedSet["t-nav"] = true
	w.mu.Unlock()

	relNav1Once.Do(func() { close(releaseNav1) })
	w.wg.Wait()

	w.mu.Lock()
	gotLatest := w.latestTargets["t-nav"].URL
	stillInjected := w.injectedSet["t-nav"]
	w.mu.Unlock()
	if gotLatest != "https://127.0.0.1:64728/c/newer" || !stillInjected || restored.Load() {
		t.Fatalf("stale nav1 callback corrupted newer nav2: latest=%q injected=%v restored=%v", gotLatest, stillInjected, restored.Load())
	}

	// B. inspectTargets 快照抓取期间若收到新事件，旧快照不得覆盖 latestTargets
	inspectDone := make(chan struct{})
	go func() {
		defer close(inspectDone)
		w.inspectTargets()
	}()
	select {
	case <-listEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for /json/list in inspectTargets")
	}

	newerEvent, _ := json.Marshal(map[string]interface{}{
		"method": "Target.targetInfoChanged",
		"params": map[string]interface{}{"targetInfo": map[string]interface{}{"targetId": "t-snap", "type": "page", "url": "https://127.0.0.1:64728/newer-event"}},
	})
	w.handleNotification(newerEvent)
	relListOnce.Do(func() { close(releaseList) })
	select {
	case <-inspectDone:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for inspectTargets")
	}
	w.wg.Wait()

	w.mu.Lock()
	snapLatest := w.latestTargets["t-snap"].URL
	w.mu.Unlock()
	if snapLatest != "https://127.0.0.1:64728/newer-event" {
		t.Fatalf("stale inspectTargets snapshot overwrote newer event: got %q", snapLatest)
	}
}

func TestWatcherRechecksTrustAfterInjection(t *testing.T) {
	const initialURL = "https://127.0.0.1:64728/c/same"
	for _, tc := range []struct {
		name, liveURL                        string
		restart, cancelWatcher, ownerTrusted bool
	}{
		{name: "ownership changed", liveURL: initialURL},
		{name: "ownership changed during restart", liveURL: initialURL, restart: true},
		{name: "origin changed during restart", liveURL: "https://127.0.0.1:64729/", restart: true, ownerTrusted: true},
		{name: "live URL unavailable during restart", restart: true, ownerTrusted: true},
		{name: "trusted on cancelled watcher", liveURL: initialURL, restart: true, cancelWatcher: true, ownerTrusted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var trustCalls atomic.Int32
			var installed atomic.Bool
			var restored atomic.Bool
			var bridgeBindingAdded atomic.Bool

			coord := NewUpdateCoordinator()
			w := newSessionWatcher(t.Context(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), new(sync.Mutex), coord)
			defer w.cancel()
			upgrader := websocket.Upgrader{}
			srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
				conn, err := upgrader.Upgrade(rw, r, nil)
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
					case "Runtime.evaluate":
						expr, _ := cmd.Params["expression"].(string)
						switch {
						case strings.Contains(expr, "__antigravityZhExitAndRestore"):
							restored.Store(true)
							installed.Store(false)
							result["result"] = map[string]interface{}{"value": "restored"}
						case strings.Contains(expr, "location.href") && cmd.Params["returnByValue"] == true:
							if tc.restart {
								coord.MarkRestarting("new-exe")
							}
							if tc.cancelWatcher {
								w.cancel()
							}
							result["result"] = map[string]interface{}{"value": tc.liveURL}
						case cmd.Params["returnByValue"] == true:
							result["result"] = map[string]interface{}{"value": installed.Load() && !strings.Contains(expr, "Cleanup")}
						default:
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
			w.trustNormalPage = func(ctx context.Context, _ Target, _ app.Config) bool {
				if trustCalls.Add(1) == 1 {
					return true
				}
				if tc.cancelWatcher {
					if _, bounded := ctx.Deadline(); ctx.Err() != nil || !bounded {
						t.Error("post-restart ownership check needs a live, bounded context")
					}
				}
				return tc.ownerTrusted
			}

			target := Target{
				ID:                   "t-same-url",
				Type:                 "page",
				URL:                  initialURL,
				DebugPort:            debugPort,
				WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-same-url", debugPort),
			}
			// 分开控制两个上下文，使最终的 href 响应与监视器取消的次序确定。
			injCtx, cancel := context.WithCancel(t.Context())
			w.executeInjection(injCtx, &pendingInjection{cancel: cancel}, target, target.URL, "事件驱动", 0)

			if tc.liveURL == initialURL && trustCalls.Load() != 2 {
				t.Fatalf("expected post-injection trust recheck even when URL unchanged, got %d trust calls", trustCalls.Load())
			}
			if w.injectedSet["t-same-url"] || w.bridgeSessions["t-same-url"] != nil || bridgeBindingAdded.Load() {
				t.Fatal("stopped or untrusted target was committed or started a bridge")
			}
			wantRestore := tc.liveURL != initialURL || !tc.ownerTrusted
			if restored.Load() != wantRestore || installed.Load() == wantRestore {
				t.Fatalf("restored=%v installed=%v, want restore=%v", restored.Load(), installed.Load(), wantRestore)
			}
		})
	}
}

func TestInspectTargetsDoesNotLeakVerificationPendingOnBridgeTrustFailure(t *testing.T) {
	var trusted atomic.Bool
	var installed atomic.Bool
	var restored atomic.Bool
	var injectCount atomic.Int32

	upgrader := websocket.Upgrader{}
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/json/list" {
			_ = json.NewEncoder(w).Encode([]Target{{
				ID:                   "t-vp",
				Type:                 "page",
				URL:                  "https://127.0.0.1:64728/c/vp",
				WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-vp", serverPort(srv)),
			}})
			return
		}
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
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "__antigravityZhExitAndRestore"):
					restored.Store(true)
					installed.Store(false)
					result["result"] = map[string]interface{}{"value": "restored"}
				case strings.Contains(expr, "location.href") && cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": "https://127.0.0.1:64728/c/vp"}
				case cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": installed.Load() && !strings.Contains(expr, "Cleanup")}
				default:
					injectCount.Add(1)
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
	w.trustNormalPage = func(_ context.Context, _ Target, _ app.Config) bool { return trusted.Load() }

	// 第 1 次巡检：已注入但桥接丢失，且属主查询失败 -> 必须撤销目标且不泄漏 verificationPending
	w.injectedSet["t-vp"] = true
	installed.Store(true)
	trusted.Store(false)
	w.inspectTargets()
	w.wg.Wait()

	if w.verificationPending["t-vp"] {
		t.Fatal("verificationPending must not be leaked after needBridge trust failure")
	}
	if !restored.Load() || w.injectedSet["t-vp"] {
		t.Fatal("target must be revoked when needBridge trust check fails")
	}

	// 第 2 次巡检：目标恢复可信、处于已注入状态但文档已丢失补丁 -> 应能正常派发 verifyInjectedTarget 并自愈重新注入
	trusted.Store(true)
	w.injectedSet["t-vp"] = true
	w.bridgeSessions["t-vp"] = &bridgeSession{cancel: func() {}}
	installed.Store(false)
	w.inspectTargets()
	w.wg.Wait()

	if injectCount.Load() == 0 || !installed.Load() {
		t.Fatalf("expected verifyInjectedTarget self-heal after prior trust failure, injectCount=%d installed=%v", injectCount.Load(), installed.Load())
	}
}

func TestWatcherRetainsPendingRestoreAcrossTransientCDPFailure(t *testing.T) {
	var failRestore atomic.Bool
	failRestore.Store(true)
	var restored atomic.Bool

	upgrader := websocket.Upgrader{}
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/json/list" {
			_ = json.NewEncoder(w).Encode([]Target{{
				ID:                   "t-retry",
				Type:                 "page",
				URL:                  "http://127.0.0.1:8000/",
				WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-retry", serverPort(srv)),
			}})
			return
		}
		if failRestore.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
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
			if cmd.Method == "Runtime.evaluate" {
				expr, _ := cmd.Params["expression"].(string)
				if strings.Contains(expr, "__antigravityZhExitAndRestore") {
					restored.Store(true)
					result["result"] = map[string]interface{}{"value": "restored"}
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
	w.trustNormalPage = func(_ context.Context, _ Target, _ app.Config) bool { return false }

	sessCtx, sessCancel := context.WithCancel(context.Background())
	target := Target{
		ID:                   "t-retry",
		Type:                 "page",
		URL:                  "http://127.0.0.1:8000/",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-retry", debugPort),
	}
	w.injectedSet["t-retry"] = true
	w.knownTopTargets["t-retry"] = target
	w.bridgeSessions["t-retry"] = &bridgeSession{cancel: sessCancel}

	// 第 1 次撤销：CDP 暂时返回 503 -> 桥接立即终止，但 pendingRestores 必须保留
	w.revokeTarget(target, 0)
	if sessCtx.Err() == nil {
		t.Fatal("bridge session must be cancelled immediately even if CDP restore fails")
	}
	if _, pending := w.pendingRestores["t-retry"]; !pending {
		t.Fatal("pendingRestores must be retained when CDP restore fails")
	}
	if restored.Load() {
		t.Fatal("restore should not have succeeded while CDP returned 503")
	}

	// 第 2 次巡检：CDP 恢复正常 -> 重试恢复成功并清除 pendingRestores
	failRestore.Store(false)
	w.inspectTargets()
	w.wg.Wait()

	if !restored.Load() {
		t.Fatal("expected pending restore retried and succeeded on subsequent inspectTargets")
	}
	if _, pending := w.pendingRestores["t-retry"]; pending {
		t.Fatal("pendingRestores must be cleared after confirmed clean restore")
	}
}

func TestWatcherBeginExitRestoresInFlightMutatedDataTargetWithoutScriptID(t *testing.T) {
	evalEntered := make(chan struct{})
	releaseEval := make(chan struct{})
	var enteredOnce, releaseOnce sync.Once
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
			if cmd.Method == "Runtime.evaluate" {
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "__antigravityZhExitAndRestore"):
					restored.Store(true)
					result["result"] = map[string]interface{}{"value": "restored"}
				case cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": false}
				default:
					enteredOnce.Do(func() { close(evalEntered) })
					select {
					case <-releaseEval:
					case <-r.Context().Done():
						return
					}
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	defer releaseOnce.Do(func() { close(releaseEval) })

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)

	splash := Target{
		ID:                   "splash-1",
		Type:                 "page",
		URL:                  "data:text/html,<html></html>",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/splash-1", debugPort),
	}
	w.injectIfMatch(splash, splash.URL, "事件驱动")

	// 等待 data: 闪屏页发出 Runtime.evaluate（但尚未收到确认），同时监听提前退出避免死等
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	poll := time.NewTicker(20 * time.Millisecond)
	defer poll.Stop()
splashWait:
	for {
		select {
		case <-evalEntered:
			break splashWait
		case <-deadline.C:
			t.Fatal("timed out waiting for data: splash target to enter Runtime.evaluate")
		case <-poll.C:
			w.mu.Lock()
			stillPending := w.injectionPending["splash-1"]
			w.mu.Unlock()
			if !stillPending {
				select {
				case <-evalEntered:
					break splashWait
				default:
					t.Fatal("executeInjection for data: splash exited early before Runtime.evaluate")
				}
			}
		}
	}

	// 退出在确认前取消在途注入，beginExit + 清理路径仍必须恢复该 data: 文档 DOM
	_, _, started := w.beginExit("caller")
	if !started {
		t.Fatal("expected beginExit to start")
	}
	releaseOnce.Do(func() { close(releaseEval) })
	w.wg.Wait()

	if !restored.Load() {
		t.Fatal("expected mutated in-flight data: target restored on beginExit even without script ID")
	}
}

func TestWatcherRevokesInFlightInjectionWhenTargetNavigatesToUntrusted(t *testing.T) {
	inFlightEntered := make(chan struct{})
	releaseInFlight := make(chan struct{})
	var enteredOnce, releaseOnce sync.Once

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
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "__antigravityZhExitAndRestore"):
					restored.Store(true)
					installed.Store(false)
					result["result"] = map[string]interface{}{"value": "restored"}
				case strings.Contains(expr, "location.href") && cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": "http://127.0.0.1:8000/"}
				case cmd.Params["returnByValue"] == true:
					val := installed.Load() && !strings.Contains(expr, "Cleanup")
					result["result"] = map[string]interface{}{"value": val}
				default:
					// 模拟注入 CDP 调用在途阻塞，等待并发导航事件到达后再返回成功。
					enteredOnce.Do(func() { close(inFlightEntered) })
					select {
					case <-releaseInFlight:
					case <-r.Context().Done():
						return
					}
					installed.Store(true)
				}
			}
			if conn.WriteJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	defer releaseOnce.Do(func() { close(releaseInFlight) })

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

	// 等待 ensureTargetInjectedWithOptions 进入 Runtime.evaluate；同时监听提前退出或超时，避免异常时挂起整个测试包。
	waitTimer := time.NewTimer(5 * time.Second)
	defer waitTimer.Stop()
	pollTicker := time.NewTicker(20 * time.Millisecond)
	defer pollTicker.Stop()
waitLoop:
	for {
		select {
		case <-inFlightEntered:
			break waitLoop
		case <-waitTimer.C:
			t.Fatal("timed out waiting for in-flight injection to enter Runtime.evaluate")
		case <-pollTicker.C:
			w.mu.Lock()
			stillPending := w.injectionPending["t-race"]
			w.mu.Unlock()
			if !stillPending {
				select {
				case <-inFlightEntered:
					break waitLoop
				default:
					t.Fatal("executeInjection exited early before reaching Runtime.evaluate")
				}
			}
		}
	}

	// 在注入完成前，目标导航到不可信的本地开发页（http://127.0.0.1:8000/）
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

	releaseOnce.Do(func() { close(releaseInFlight) })
	w.wg.Wait()

	if w.injectedSet["t-race"] || w.bridgeSessions["t-race"] != nil {
		t.Fatalf("in-flight raced target must not stay injected or keep bridge: injected=%v bridge=%v",
			w.injectedSet["t-race"], w.bridgeSessions["t-race"] != nil)
	}
	if bridgeBindingAdded.Load() {
		t.Fatal("bridge binding must never be installed after target navigated to untrusted page mid-injection")
	}
	if !restored.Load() {
		t.Fatal("expected raced page restored after post-injection revalidation failed")
	}
}

func TestDataPageRendererProtocolGuard(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is needed to exercise the data: protocol guard")
	}
	const harness = `
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = process.argv[1];
for (const [protocol, expected] of [
  ['data:', true],
  ['http:', false],
  ['https:', false],
  ['file:', false],
]) {
  const ctx = { location: { protocol } };
  vm.runInNewContext(source, ctx);
  assert.equal(ctx.patched === true, expected, protocol);
}`
	cmd := exec.Command(node, "-e", harness, dataPageInjectionSource("globalThis.patched = true;"))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("data: protocol guard failed: %v\n%s", err, output)
	}
}

func TestStaleBridgeSessionDoesNotRevokeSuccessorSession(t *testing.T) {
	trustEntered := make(chan struct{})
	releaseTrust := make(chan struct{})
	var enteredOnce, releaseOnce sync.Once
	var restored atomic.Bool

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var writeMu sync.Mutex
		writeJSON := func(v interface{}) error {
			writeMu.Lock()
			defer writeMu.Unlock()
			return conn.WriteJSON(v)
		}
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
			case "Page.getFrameTree":
				result["frameTree"] = map[string]interface{}{"frame": map[string]interface{}{"id": "MAIN-FRAME", "url": "https://127.0.0.1:64728/c/old"}}
			case "Runtime.enable":
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      1,
							"origin":  "https://127.0.0.1:64728",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "MAIN-FRAME"},
						},
					},
				})
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				if strings.Contains(expr, "location.href") {
					result["result"] = map[string]interface{}{"value": "https://127.0.0.1:64728/c/old"}
				} else if strings.Contains(expr, "__antigravityZhExitAndRestore") {
					restored.Store(true)
					result["result"] = map[string]interface{}{"value": "restored"}
				}
			}
			if writeJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	defer releaseOnce.Do(func() { close(releaseTrust) })

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	w.trustNormalPage = func(_ context.Context, _ Target, _ app.Config) bool {
		enteredOnce.Do(func() { close(trustEntered) })
		<-releaseTrust
		return false
	}

	target := Target{
		ID:                   "t-stale-bridge",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/old",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-stale-bridge", debugPort),
	}
	w.injectedSet["t-stale-bridge"] = true
	w.startBridgeSession(target, 0)

	select {
	case <-trustEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for stale bridge trust check")
	}

	// 在旧会话属主检查返回前，后继导航已接管该 target 并安装了新桥接会话
	succCtx, succCancel := context.WithCancel(context.Background())
	defer succCancel()
	successor := &bridgeSession{cancel: succCancel, authorizedOrigin: "https://127.0.0.1:64729"}
	w.mu.Lock()
	oldSess := w.bridgeSessions["t-stale-bridge"]
	w.bridgeSessions["t-stale-bridge"] = successor
	w.targetSeq["t-stale-bridge"]++
	w.injectedSet["t-stale-bridge"] = true
	w.mu.Unlock()
	if oldSess != nil {
		oldSess.cancel()
	}

	releaseOnce.Do(func() { close(releaseTrust) })
	w.wg.Wait()

	if succCtx.Err() != nil {
		t.Fatal("stale bridge session must not cancel successor bridge session")
	}
	if w.bridgeSessions["t-stale-bridge"] != successor || !w.injectedSet["t-stale-bridge"] {
		t.Fatal("stale bridge session must not clear successor state")
	}
	if restored.Load() {
		t.Fatal("stale bridge session must not restore DOM of successor document")
	}
}

func TestBridgeExitAlwaysCallsFinishExitWhenCallerRefreshes(t *testing.T) {
	bridgeReady := make(chan struct{})
	triggerExitAndRefresh := make(chan struct{})
	var readyOnce sync.Once
	var resolvedExit atomic.Bool

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var writeMu sync.Mutex
		writeJSON := func(v interface{}) error {
			writeMu.Lock()
			defer writeMu.Unlock()
			return conn.WriteJSON(v)
		}
		go func() {
			select {
			case <-triggerExitAndRefresh:
				// 发送 exitInjection 请求，并紧接着模拟主帧导航刷新清除旧上下文授权
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.bindingCalled",
					"params": map[string]interface{}{
						"name":               bridgeBindingName,
						"payload":            `{"id":"exit-1","action":"exitInjection"}`,
						"executionContextId": 1,
					},
				})
				time.Sleep(15 * time.Millisecond)
				_ = writeJSON(map[string]interface{}{
					"method": "Page.frameNavigated",
					"params": map[string]interface{}{
						"frame": map[string]interface{}{"id": "MAIN-FRAME", "url": "https://127.0.0.1:64728/c/reloaded"},
					},
				})
			case <-r.Context().Done():
			}
		}()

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
			case "Page.getFrameTree":
				result["frameTree"] = map[string]interface{}{"frame": map[string]interface{}{"id": "MAIN-FRAME", "url": "https://127.0.0.1:64728/c/1"}}
			case "Runtime.enable":
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      1,
							"origin":  "https://127.0.0.1:64728",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "MAIN-FRAME"},
						},
					},
				})
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				switch {
				case strings.Contains(expr, "location.href"):
					result["result"] = map[string]interface{}{"value": "https://127.0.0.1:64728/c/1"}
				case strings.Contains(expr, "__antigravityHansBridgeAvailable"):
					readyOnce.Do(func() { close(bridgeReady) })
				case strings.Contains(expr, "__antigravityHansBridgeResolve"):
					resolvedExit.Store(true)
				case cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": true}
				}
			}
			if writeJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()

	// 另一个窗口在恢复期间稍微延迟 80ms，确保调用窗口的 Page.frameNavigated 在 beginExit 返回前到达。
	otherSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(80 * time.Millisecond)
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var cmd struct {
			ID int64 `json:"id"`
		}
		if conn.ReadJSON(&cmd) == nil {
			_ = conn.WriteJSON(map[string]interface{}{
				"id":     cmd.ID,
				"result": map[string]interface{}{"result": map[string]interface{}{"value": "restored"}},
			})
		}
	}))
	defer otherSrv.Close()

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	w.trustNormalPage = func(_ context.Context, _ Target, _ app.Config) bool { return true }

	caller := Target{
		ID:                   "caller-refresh",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/1",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/caller-refresh", debugPort),
	}
	otherPort := serverPort(otherSrv)
	w.injectedSet[caller.ID] = true
	w.knownTopTargets[caller.ID] = caller
	w.knownTopTargets["other-slow"] = Target{
		ID:                   "other-slow",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/2",
		DebugPort:            otherPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/other-slow", otherPort),
	}
	w.startBridgeSession(caller, 0)

	select {
	case <-bridgeReady:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for caller bridge ready")
	}

	close(triggerExitAndRefresh)

	select {
	case <-w.ctx.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("finishExit must still cancel watcher context even if caller refreshed during beginExit")
	}
	w.wg.Wait()
	if resolvedExit.Load() {
		t.Fatal("exit ack must not be evaluated into revoked caller execution context")
	}
}

func TestBeginExitRetriesTransientRestoreFailureAndReportsUnconfirmedExtras(t *testing.T) {
	var attempts atomic.Int32
	upgrader := websocket.Upgrader{}
	flakySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var cmd struct {
			ID int64 `json:"id"`
		}
		if conn.ReadJSON(&cmd) == nil {
			_ = conn.WriteJSON(map[string]interface{}{
				"id":     cmd.ID,
				"result": map[string]interface{}{"result": map[string]interface{}{"value": "restored"}},
			})
		}
	}))
	defer flakySrv.Close()

	flakyPort := serverPort(flakySrv)
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	w.knownTopTargets["caller"] = Target{ID: "caller", URL: "https://127.0.0.1:64728/c/1"}
	w.knownTopTargets["flaky-other"] = Target{
		ID:                   "flaky-other",
		URL:                  "https://127.0.0.1:64728/c/2",
		DebugPort:            flakyPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/flaky-other", flakyPort),
	}
	// 不可达的闪屏页重试全部失败后，应在退出结果中体现为未确认恢复（otherCount > restoredCount）。
	w.knownOtherTargets["unreachable-splash"] = Target{
		ID:  "unreachable-splash",
		URL: "data:text/html,<html></html>",
	}

	otherCount, restoredCount, started := w.beginExit("caller")
	if !started {
		t.Fatal("expected beginExit to start")
	}
	if attempts.Load() < 2 {
		t.Fatalf("expected beginExit to retry transient 503 restore, got %d attempts", attempts.Load())
	}
	if restoredCount != 1 {
		t.Fatalf("expected flaky-other restored after retry, got restoredCount=%d", restoredCount)
	}
	if otherCount != 2 {
		t.Fatalf("expected unconfirmed extra splash failure reflected in otherCount=2, got %d", otherCount)
	}
	if _, stillPending := w.pendingRestores["flaky-other"]; stillPending {
		t.Fatal("confirmed flaky-other must be cleared from pendingRestores")
	}
	if _, stillPending := w.pendingRestores["unreachable-splash"]; !stillPending {
		t.Fatal("unconfirmed unreachable-splash must remain in pendingRestores")
	}

	// 验证 exitInjection 响应在全部恢复失败（restoredCount == 0）时显式序列化 restoredOtherCount:0，避免前端 undefined < 1 误判成功。
	_, exitResp := handleBridgeAction(context.Background(), `{"id":"e0","action":"exitInjection"}`, "caller", bridgeDeps{
		version: "v0.5.5",
		cfg:     app.DefaultNormal(),
		onExit:  func(string) (int, int, bool) { return 1, 0, true },
	})
	rawJSON, err := json.Marshal(exitResp)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]interface{}
	if err := json.Unmarshal(rawJSON, &decoded); err != nil {
		t.Fatal(err)
	}
	if _, exists := decoded["restoredOtherCount"]; !exists || decoded["restoredOtherCount"] != float64(0) {
		t.Fatalf("expected explicit restoredOtherCount:0 in exitInjection JSON, got %s", string(rawJSON))
	}
	if decoded["otherWindowsCount"] != float64(1) {
		t.Fatalf("expected otherWindowsCount:1 in exitInjection JSON, got %s", string(rawJSON))
	}
}

func TestSameURLReloadInSameBridgeSessionNotRevokedByStaleContextFailure(t *testing.T) {
	ctx1TrustEntered := make(chan struct{})
	releaseCtx1Trust := make(chan struct{})
	triggerCtx2 := make(chan struct{})
	ctx2Authorized := make(chan struct{})
	var enteredOnce, releaseOnce, triggerOnce, auth2Once sync.Once
	var trustCalls atomic.Int32
	var installedInCtx2 atomic.Bool

	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var writeMu sync.Mutex
		writeJSON := func(v interface{}) error {
			writeMu.Lock()
			defer writeMu.Unlock()
			return conn.WriteJSON(v)
		}
		go func() {
			select {
			case <-triggerCtx2:
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      2,
							"origin":  "https://127.0.0.1:64728",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "MAIN-FRAME"},
						},
					},
				})
			case <-r.Context().Done():
			}
		}()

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
			case "Page.getFrameTree":
				result["frameTree"] = map[string]interface{}{"frame": map[string]interface{}{"id": "MAIN-FRAME", "url": "https://127.0.0.1:64728/c/same"}}
			case "Runtime.enable":
				_ = writeJSON(map[string]interface{}{
					"method": "Runtime.executionContextCreated",
					"params": map[string]interface{}{
						"context": map[string]interface{}{
							"id":      1,
							"origin":  "https://127.0.0.1:64728",
							"auxData": map[string]interface{}{"isDefault": true, "frameId": "MAIN-FRAME"},
						},
					},
				})
			case "Runtime.evaluate":
				expr, _ := cmd.Params["expression"].(string)
				ctxID, _ := parseCDPInt64(cmd.Params["contextId"])
				switch {
				case strings.Contains(expr, "location.href"):
					result["result"] = map[string]interface{}{"value": "https://127.0.0.1:64728/c/same"}
				case strings.Contains(expr, "__antigravityHansBridgeAvailable"):
					if ctxID == 2 {
						auth2Once.Do(func() { close(ctx2Authorized) })
					}
				case cmd.Params["returnByValue"] == true:
					result["result"] = map[string]interface{}{"value": ctxID == 2 && installedInCtx2.Load()}
				default:
					if ctxID == 2 {
						installedInCtx2.Store(true)
					}
				}
			}
			if writeJSON(map[string]interface{}{"id": cmd.ID, "result": result}) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	defer func() {
		triggerOnce.Do(func() { close(triggerCtx2) })
		releaseOnce.Do(func() { close(releaseCtx1Trust) })
	}()

	debugPort := serverPort(srv)
	cfg := app.Config{Kind: app.KindNormal, Name: app.DefaultNormal().Name, Exe: app.DefaultNormal().Exe, Port: debugPort}
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), cfg, "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	defer func() {
		w.cancel()
		w.wg.Wait()
	}()
	// 上下文 1 的首次属主校验返回 false（模拟旧文档检查失败），而在返回前同 URL 刷新已创建上下文 2；
	// 上下文 2 随后应保持同一 bridgeSession 并顺利通过校验与授权。
	w.trustNormalPage = func(_ context.Context, _ Target, _ app.Config) bool {
		if trustCalls.Add(1) == 1 {
			enteredOnce.Do(func() { close(ctx1TrustEntered) })
			<-releaseCtx1Trust
			return false
		}
		return true
	}

	target := Target{
		ID:                   "t-same-reload",
		Type:                 "page",
		URL:                  "https://127.0.0.1:64728/c/same",
		DebugPort:            debugPort,
		WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/t-same-reload", debugPort),
	}
	w.injectedSet["t-same-reload"] = true
	w.startBridgeSession(target, 0)

	select {
	case <-ctx1TrustEntered:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for ctx 1 trust check")
	}

	// 在 ctx 1 的校验返回前，同 URL 刷新在同一 bridgeSession 和同一 targetSeq 下登记了新上下文 ctx 2
	triggerOnce.Do(func() { close(triggerCtx2) })
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		w.mu.Lock()
		sess := w.bridgeSessions["t-same-reload"]
		w.mu.Unlock()
		if sess != nil && sess.isLatestMain(2) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	releaseOnce.Do(func() { close(releaseCtx1Trust) })

	select {
	case <-ctx2Authorized:
	case <-time.After(3 * time.Second):
		t.Fatal("stale ctx 1 failure must not tear down same-URL reload ctx 2 in same bridge session")
	}
}
