package main

import (
	"flag"
	"fmt"
	"log/slog"
	"os"

	"chatbot/backend/gateway/config"
	"chatbot/backend/gateway/daemonws"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/rpc"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/pkg/boot"
	applog "chatbot/backend/pkg/log"
)

func run() error {
	path := boot.ConfigPathFlag("gateway/resources/config.example.yaml")
	flag.Parse()
	c, err := config.Load(*path)
	if err != nil {
		return err
	}
	boot.InitLog(c.Server.Name, c.Server.Mode, c.Log)
	defer applog.Close()
	closer, err := boot.InitTracing(c.Server.Name, c.Jaeger)
	if err != nil {
		return err
	}
	defer closer.Close()
	client, err := rpc.New(c)
	if err != nil {
		return fmt.Errorf("创建 RPC client 失败: %w", err)
	}
	h, err := boot.NewHertz(boot.HertzOptions{
		Addr: c.Server.Addr, AdvertiseAddr: c.Server.AdvertiseAddr, ServiceName: c.Server.Name,
		ConsulAddr: c.Registry.Address, ConsulEnable: boot.ConsulEnabled(c.Registry), CheckInterval: c.Registry.CheckInterval(),
		TracingEnabled: true, MaxRequestBodyBytes: c.Server.MaxRequestBodyBytes,
	})
	if err != nil {
		return err
	}
	hub := sse.NewEventHub()
	daemonHub := daemonws.NewHub()
	responder := sse.NewAgentResponder(client, hub)
	responder.SetDaemonHub(daemonHub)
	handler := imhandler.New(client, hub, responder, c.JWTSecret)
	handler.SetDaemonHub(daemonHub)
	defer func() {
		daemonHub.Close()
		responder.Shutdown()
		hub.Close()
	}()
	router.Register(h, handler, c.JWTSecret)
	ctx, stop := boot.SignalContext()
	defer stop()
	go func() {
		<-ctx.Done()
		daemonHub.Close()
		responder.Shutdown()
		hub.Close()
	}()
	slog.Info("网关正在启动", "addr", c.Server.Addr)
	return boot.RunHertz(ctx, h)
}

func main() {
	if err := run(); err != nil {
		slog.Error("网关退出", "error", err)
		os.Exit(1)
	}
}
