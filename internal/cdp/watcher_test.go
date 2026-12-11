package cdp

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"antigravity-hans/internal/app"
)

func TestWatchContextClosesBlockedBrowserRead(t *testing.T) {
	connected := make(chan struct{})
	disconnected := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("/json/version", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"webSocketDebuggerUrl":"ws://%s/devtools/browser/test"}`, r.Host)
	})
	mux.HandleFunc("/json/list", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "[]") })
	mux.HandleFunc("/devtools/browser/test", func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		defer close(disconnected)
		if _, _, err := conn.ReadMessage(); err == nil {
			close(connected)
			_, _, _ = conn.ReadMessage()
		}
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	_, portText, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan WatchResult, 1)
	go func() {
		var mu sync.Mutex
		done <- WatchContext(ctx, app.Config{Name: "本地测试端点", Port: port}, "", "", make(map[string]bool), &mu)
	}()
	select {
	case <-connected:
	case <-time.After(time.Second):
		t.Fatal("未建立测试连接")
	}
	cancel()
	select {
	case result := <-done:
		if result.UserExited {
			t.Fatal("外部取消被误报为页面退出")
		}
	case <-time.After(250 * time.Millisecond):
		t.Fatal("取消后监视器仍阻塞在 ReadMessage")
	}
	select {
	case <-disconnected:
	case <-time.After(250 * time.Millisecond):
		t.Fatal("服务端仍未观察到 WebSocket 关闭")
	}
}

func TestReconnectBrowserContextCancelsBackoff(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
	defer cancel()
	start := time.Now()
	conn, ok := reconnectBrowserContext(ctx, app.Config{}, 5*time.Second)
	if ok || conn != nil || time.Since(start) > 250*time.Millisecond {
		t.Fatal("取消后重连未及时终止")
	}
}

func TestPermanentInjectionFailureSkipsRetriesWithinCooldown(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w := newSessionWatcher(ctx, app.DefaultNormal(), "", "", map[string]bool{}, &sync.Mutex{})
	target := Target{ID: "err", URL: "https://127.0.0.1:45731/"}

	if w.skipFailedInjection("err", 0, target.URL) {
		t.Fatal("未记录失败前不应跳过")
	}
	w.recordInjectionFailure(target, 0)
	if !w.skipFailedInjection("err", 0, target.URL) {
		t.Fatal("永久性失败后冷却期内应跳过重复尝试")
	}
	if w.skipFailedInjection("err", 1, target.URL) {
		t.Fatal("序号变化后不应跳过")
	}
	if w.skipFailedInjection("err", 0, "https://127.0.0.1:45731/other") {
		t.Fatal("URL 变化后不应跳过")
	}

	w.mu.Lock()
	w.failedTargets["err"] = failedTargetEntry{signature: injectionFailureSignature(0, target.URL), at: time.Now().Add(-3 * time.Second)}
	w.mu.Unlock()
	if w.skipFailedInjection("err", 0, target.URL) {
		t.Fatal("冷却时间结束后应允许重试")
	}
}

func TestDialCDPContextCancelsHandshake(t *testing.T) {
	started := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
	}))
	defer server.Close()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		conn, _, err := dialCDPContext(ctx, fmt.Sprintf("ws://127.0.0.1:%d/devtools/browser/test", port), port)
		if conn != nil {
			_ = conn.Close()
		}
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("未开始测试握手")
	}
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("已取消的握手应返回错误")
		}
	case <-time.After(250 * time.Millisecond):
		t.Fatal("已取消的握手仍在等待升级响应")
	}
}
