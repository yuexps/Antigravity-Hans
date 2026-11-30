//go:build !darwin && !windows

package tray

import "context"

// Run 在没有原生托盘支持的平台上等待守护退出。
func Run(ctx context.Context, _ Handlers, _ <-chan struct{}) error {
	<-ctx.Done()
	return nil
}
