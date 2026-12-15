package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/config"
	"chatbot/backend/gateway/daemonws"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/rpc"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/gateway/storage"
	"chatbot/backend/pkg/boot"
	applog "chatbot/backend/pkg/log"
	imdao "chatbot/backend/services/im/dao"
	"gorm.io/gorm"
)

type pgWorkspaceMemberRemover struct {
	db *gorm.DB
}

func (r pgWorkspaceMemberRemover) RemoveWorkspaceMember(ctx context.Context, workspaceID, actorID, targetUserID string) ([]string, error) {
	return imdao.RemoveWorkspaceMemberWithDB(ctx, r.db, workspaceID, actorID, targetUserID)
}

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
	var schedDB boot.Database
	var redisPing func(ctx context.Context) error
	h, err := boot.NewHertz(boot.HertzOptions{
		Addr: c.Server.Addr, AdvertiseAddr: c.Server.AdvertiseAddr, ServiceName: c.Server.Name,
		ConsulAddr: c.Registry.Address, ConsulEnable: boot.ConsulEnabled(c.Registry), CheckInterval: c.Registry.CheckInterval(),
		TracingEnabled: true, MaxRequestBodyBytes: c.Server.MaxRequestBodyBytes,
		ReadinessCheck: func(ctx context.Context) error {
			if schedDB != nil {
				sqlDB, sqlErr := schedDB.GORM().DB()
				if sqlErr != nil {
					return fmt.Errorf("postgres handle unavailable: %w", sqlErr)
				}
				if pingErr := sqlDB.PingContext(ctx); pingErr != nil {
					return fmt.Errorf("postgres not ready: %w", pingErr)
				}
			}
			if redisPing != nil {
				if rErr := redisPing(ctx); rErr != nil {
					return fmt.Errorf("redis not ready: %w", rErr)
				}
			}
			return nil
		},
	})
	if err != nil {
		return err
	}
	var schedStore scheduler.Store
	if strings.TrimSpace(os.Getenv("DATABASE_DSN")) != "" {
		dbCtx, dbCancel := context.WithTimeout(context.Background(), 10*time.Second)
		var dbErr error
		schedDB, dbErr = boot.InitDB(dbCtx, boot.DatabaseFromEnv(boot.DatabaseConf{
			MaxOpenConns:           5,
			MaxIdleConns:           2,
			ConnMaxLifetimeSeconds: 300,
			SQLLogLevel:            "warn",
		}))
		dbCancel()
		if dbErr != nil {
			return fmt.Errorf("初始化定时任务数据库失败: %w", dbErr)
		}
		defer schedDB.Close()
		pgStore, pgErr := scheduler.NewPostgresStore(schedDB)
		if pgErr != nil {
			return fmt.Errorf("初始化定时任务表失败: %w", pgErr)
		}
		schedStore = pgStore
		slog.Info("定时任务调度器已启用 PostgreSQL 持久化")
	} else {
		schedStore = scheduler.NewMemoryStore()
		slog.Info("定时任务调度器使用内存存储（未设置 DATABASE_DSN）")
	}

	hub := sse.NewEventHub()
	daemonHub := daemonws.NewHub()
	responder := sse.NewAgentResponder(client, hub)
	responder.SetDaemonHub(daemonHub)
	schedulerEngine := scheduler.NewEngine(schedStore, client, hub, daemonHub, responder)
	handler := imhandler.New(client, hub, responder, c.JWTSecret)
	handler.SetDaemonHub(daemonHub)
	handler.SetScheduler(schedulerEngine)
	if schedDB != nil {
		handler.SetWorkspaceMemberRemover(pgWorkspaceMemberRemover{db: schedDB.GORM()})
		pgContactsStore, cErr := imdao.NewPostgresContactsGraphStore(schedDB.GORM())
		if cErr != nil {
			return fmt.Errorf("初始化好友关系表失败: %w", cErr)
		}
		handler.SetContactsGraphStore(pgContactsStore)
		pgInviteStore, invErr := imdao.NewPostgresInviteStore(schedDB.GORM())
		if invErr != nil {
			return fmt.Errorf("初始化邀请链接表失败: %w", invErr)
		}
		handler.SetInviteStore(pgInviteStore)
		pgWorkdirStore, wdErr := imdao.NewPostgresIssueWorkdirStore(schedDB.GORM())
		if wdErr != nil {
			return fmt.Errorf("初始化任务执行目录表失败: %w", wdErr)
		}
		handler.SetIssueWorkdirStore(pgWorkdirStore)
		responder.SetWorkdirResolver(func(ctx context.Context, groupID string) string {
			dir, err := pgWorkdirStore.GetWorkdirByGroupID(ctx, groupID)
			if err != nil {
				slog.Warn("查询任务执行目录失败", "group_id", groupID, "error", err)
				return ""
			}
			return dir
		})
		pgAgentWorkdirStore, awdErr := imdao.NewPostgresAgentWorkdirStore(schedDB.GORM())
		if awdErr != nil {
			return fmt.Errorf("初始化 Agent 执行目录表失败: %w", awdErr)
		}
		handler.SetAgentWorkdirStore(pgAgentWorkdirStore)
		pgDaemonTaskStore, dtErr := imdao.NewPostgresDaemonTaskStore(schedDB.GORM())
		if dtErr != nil {
			return fmt.Errorf("初始化 Daemon 运行任务表失败: %w", dtErr)
		}
		handler.SetDaemonTaskStore(pgDaemonTaskStore)
		pgDaemonTokenStore, dtokErr := imdao.NewPostgresDaemonTokenStore(schedDB.GORM())
		if dtokErr != nil {
			return fmt.Errorf("初始化 Daemon Token 表失败: %w", dtokErr)
		}
		handler.SetDaemonTokenStore(pgDaemonTokenStore)
		pgDaemonRuntimeStore, drtErr := imdao.NewPostgresDaemonRuntimeStore(schedDB.GORM())
		if drtErr != nil {
			return fmt.Errorf("初始化 Daemon Runtime 绑定表失败: %w", drtErr)
		}
		handler.SetDaemonRuntimeStore(pgDaemonRuntimeStore)
		handler.SetMessagePageStore(imdao.NewPostgresMessagePageStore(schedDB.GORM()))
	} else {
		slog.Warn("网关未配置 DATABASE_DSN，邀请链接、好友关系、任务与 Agent 执行目录存储正运行在隔离的内存回退模式，无法与远程 IM 进程共享状态")
	}
	defer func() {
		schedulerEngine.Stop()
		daemonHub.Close()
		responder.Shutdown()
		hub.Close()
	}()
	var clusterRelay cluster.Relay
	redisCfg := cluster.LoadRedisConfigFromEnv()
	if redisCfg.Enabled() {
		rCtx, rCancel := context.WithTimeout(context.Background(), 5*time.Second)
		redisClient, rErr := cluster.NewRedisClient(rCtx, redisCfg)
		rCancel()
		if rErr != nil {
			return fmt.Errorf("初始化 Redis 集群中继失败 (%s): %w", redisCfg.Addr, rErr)
		}
		defer redisClient.Close()
		relay := cluster.NewRedisRelay(redisClient, redisCfg.KeyPrefix)
		liveness := cluster.NewRedisLivenessStore(redisClient, redisCfg.KeyPrefix)
		hub.SetRelay(relay)
		daemonHub.SetRelay(relay)
		daemonHub.SetLivenessStore(liveness)
		handler.SetClusterRelay(relay)
		handler.SetTokenCache(cluster.NewRedisTokenCache(redisClient, redisCfg.KeyPrefix))
		handler.SetRateLimitBackend(cluster.NewRedisRateLimitBackend(redisClient, redisCfg.KeyPrefix))
		redisPing = func(ctx context.Context) error {
			return redisClient.Ping(ctx).Err()
		}
		clusterRelay = relay
		slog.Info("网关已启用 Redis Streams 集群中继、Runtime Liveness 与分布式限流", "redis_addr", redisCfg.Addr, "node_id", relay.NodeID())
	} else {
		slog.Info("网关运行在单节点模式（未设置 REDIS_ADDR）")
	}

	if s3Store, s3Err := storage.NewS3BlobStoreFromEnv(); s3Err != nil {
		return fmt.Errorf("初始化 S3 对象存储失败: %w", s3Err)
	} else if s3Store != nil {
		handler.SetUploadBlobStore(s3Store)
		slog.Info("网关已启用 S3 兼容对象存储", "bucket", s3Store.Bucket(), "endpoint", s3Store.Endpoint())
	}

	router.Register(h, handler, c.JWTSecret)
	ctx, stop := boot.SignalContext()
	defer stop()
	if clusterRelay != nil {
		clusterRelay.Start(ctx, func(ev cluster.SSERelayMessage) {
			hub.DeliverRemote(ev.Topics, ev.IncludeGlobal, ev.EventType, ev.Data)
		}, func(sig cluster.DaemonSignal) {
			daemonHub.HandleRemoteSignal(sig)
		})
		defer clusterRelay.Close()
	}
	schedulerEngine.Start(ctx)
	handler.StartDaemonTaskSweeper(ctx)
	slog.Info("网关正在启动", "addr", c.Server.Addr)
	// Wait for Hertz HTTP graceful drain to finish BEFORE defer tears down hubs & cluster relay.
	return boot.RunHertz(ctx, h)
}

func main() {
	if err := run(); err != nil {
		slog.Error("网关退出", "error", err)
		os.Exit(1)
	}
}
