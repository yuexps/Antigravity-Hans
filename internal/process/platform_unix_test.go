//go:build !windows

package process

import (
	"os"
	"syscall"
	"testing"
	"time"
)

func TestStopMonitorSignalsBeforeForceKill(t *testing.T) {
	for _, exitsGracefully := range []bool{true, false} {
		now := time.Time{}
		terminated, killed := false, false
		err := stopMonitorWith(func(sig os.Signal) error {
			if sig != syscall.SIGTERM {
				t.Fatalf("应先发送 SIGTERM，实际 %v", sig)
			}
			terminated = true
			return nil
		}, func() error {
			if !terminated || now.Sub(time.Time{}) != 2*time.Second {
				t.Fatal("强制退出必须等满 2 秒")
			}
			killed = true
			return nil
		}, func() bool {
			return !exitsGracefully || now.Sub(time.Time{}) < 100*time.Millisecond
		}, func() time.Time { return now }, func(d time.Duration) { now = now.Add(d) })
		if err != nil || !terminated || killed == exitsGracefully {
			t.Fatalf("停止结果不符: err=%v SIGTERM=%t SIGKILL=%t", err, terminated, killed)
		}
	}
}
