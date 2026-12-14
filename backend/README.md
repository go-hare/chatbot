# ChatBot 后端服务

ChatBot 后端采用分层 Go 服务架构，由 **Hertz** 网关（`gateway`）与 **Kitex** 内部 RPC 服务（`services/im`）组成。网关提供 REST API、SSE 实时事件流（`/api/v1/events/stream`）和本地守护进程 WebSocket 通道（`/api/v1/daemon/ws`）；`services/im` 负责用户认证、多工作空间与群权限隔离、群聊消息、多 Agent 协作调度、群规则与知识库、任务看板及上传元数据管理。

## 目录结构

| 路径 | 职责 |
| --- | --- |
| `gateway/` | Hertz HTTP / SSE / WebSocket 网关，端口 `7900`，健康探针 `/api/health` 与 `/ready` |
| `services/im/` | Kitex RPC 服务，端口 `8810`，内部探针 `8811/ready`，内嵌建表 SQL `services/im/model/sql/im.sql` |
| `idl/im.thrift` | Kitex Thrift IDL 定义 |
| `kitex_gen/` | 由 `make gen` 生成的 Kitex 代码（勿手工修改） |
| `pkg/boot/` | 统一启动层：配置加载、zap 日志、探针、Consul 注册与观测 |
| `cmd/devtoken/` | 本地开发 JWT 签发工具 |
| `scripts/smoke/` | 端到端进程级冒烟测试脚本 |
| `scripts/check-architecture/` | 依赖方向与分层边界静态检查 |
| `scripts/publish-docker.sh` | 多架构 Docker 镜像构建与推送脚本 |

## 环境要求

- 本地 Go 源码开发：`Go 1.26.5`（见 `go.mod`）与 `make`
- 容器化部署：Docker Engine + Docker Compose v2（支持 `docker buildx` 用于多架构构建）

## 本地源码启动（内存模式）

以下命令均在 `backend/` 目录下执行。内存模式无需安装 PostgreSQL，进程退出后数据清空。

### 1. 下载依赖并构建

```bash
go mod download
make build
```

构建产物位于 `gateway/bin/gateway`、`services/im/bin/im` 与 `cmd/devtoken/bin/devtoken`。

### 2. 启动 `services/im` RPC 服务

```bash
go run -buildvcs=false ./services/im/cmd -c services/im/resources/config.example.yaml
```

服务监听 `127.0.0.1:8810`，健康探针监听 `127.0.0.1:8811`。

### 3. 启动 `gateway` 网关

在另一个终端设置至少 32 字节的随机 `JWT_SECRET` 并启动网关：

```bash
export JWT_SECRET="$(openssl rand -base64 36)"
go run -buildvcs=false ./gateway -c gateway/resources/config.example.yaml
```

`JWT_SECRET` 仅从环境变量读取。空值、不足 32 字节、重复字符或已知占位值会触发启动失败。

### 4. 验证公开探针

```bash
curl -sS http://127.0.0.1:7900/api/health
curl -sS http://127.0.0.1:7900/ready
curl -sS http://127.0.0.1:7900/api/v1/ping
```

`/api/health` 与 `/ready` 验证网关进程可达，`/api/v1/ping` 实际发起 Kitex RPC 请求到 `services/im`。

## Docker 生产部署（推荐）

官方已发布 `linux/amd64` 与 `linux/arm64` 多架构镜像：

- `docker.io/qingyun112333/chatbot-im:latest`（约 37 MB，非 root `65532:65532`，Alpine 3.22 + `ca-certificates` + `tzdata`，内置 `/app/config.yaml` 与 `/app/config.postgres.yaml`）
- `docker.io/qingyun112333/chatbot-gateway:latest`（约 38 MB，非 root `65532:65532`，内置 `/app/config.yaml` 与 `/app/release.json`，默认 `CHATBOT_RELEASE_MANIFEST_PATH=/app/release.json`、`UPLOADS_DIR=/data/uploads`）

PostgreSQL 模式下，`services/im` 启动时会在数据库 advisory lock 下自动从内嵌的 `services/im/model/sql/im.sql` 初始化表结构，无需挂载宿主机 SQL 文件或配置文件。

### 使用 `compose.prod.yaml` 一键启动

```bash
cp .env.prod.example .env.prod
```

编辑 `.env.prod`，配置以下变量：

- `IMAGE_REGISTRY`：默认 `docker.io`（支持 `ghcr.io`）
- `IMAGE_OWNER`：例如 `qingyun112333`
- `IMAGE_TAG`：默认 `latest`（生产环境可指定版本标签，如 `v20261214-6c2c946`）
- `POSTGRES_PASSWORD`：PostgreSQL 密码（可用 `openssl rand -hex 24` 生成）
- `JWT_SECRET`：不少于 32 字节的随机密钥（可用 `openssl rand -base64 36` 生成）
- `GATEWAY_PORT`：网关宿主机暴露端口，默认 `7900`
- `CORS_ALLOWED_ORIGINS`：可选，逗号分隔的额外允许跨域 Origin

拉取镜像并启动：

```bash
docker compose --env-file .env.prod -f compose.prod.yaml pull && docker compose --env-file .env.prod -f compose.prod.yaml up -d
```

服务运行后使用持久化命名卷 `im-postgres` 存储 PostgreSQL 数据，`gateway-uploads` 存储用户上传文件。停止服务执行：

```bash
docker compose --env-file .env.prod -f compose.prod.yaml down
```

## 本地源码容器构建

从当前源码直接构建 `im` 与 `gateway` 镜像并搭配 `postgres:17-alpine` 启动：

```bash
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export JWT_SECRET="$(openssl rand -base64 36)"
docker compose -f compose.yaml -f compose.postgres.yaml up --build -d
```

该组合会向 `im` 与 `gateway` 同时注入 `DATABASE_DSN`，将 `gateway` 绑定到 `127.0.0.1:7900`，`postgres` 绑定到 `127.0.0.1:5432`，并挂载 `im-postgres` 与 `gateway-uploads` 命名卷。

仅需内存模式容器时运行：

```bash
export JWT_SECRET="$(openssl rand -base64 36)"
docker compose up --build -d
```

## 多架构镜像构建与发布

`scripts/publish-docker.sh` 使用 `docker-container` buildx builder（`chatbot-multiarch`）和 `Dockerfile` 中的 `--platform=$BUILDPLATFORM` 原生 Go 交叉编译，构建并推送 `linux/amd64,linux/arm64` 多架构镜像。

脚本默认启用 `--dry-run`，仅输出解析后的构建命令：

```bash
./scripts/publish-docker.sh --owner qingyun112333
```

登录镜像仓库后传入 `--push` 执行实际构建与推送：

```bash
docker login
./scripts/publish-docker.sh --owner qingyun112333 --push
```

支持的常用参数：

- `--registry <host>`：默认 `docker.io`，支持 `ghcr.io`
- `--owner <owner>`：镜像命名空间或用户名（自动转小写）
- `--tag <tag>`：镜像标签，默认 `vYYYYMMDD-<git-short-sha>`
- `--platforms <platforms>`：目标架构，默认 `linux/amd64,linux/arm64`
- `--no-latest`：不同步推送 `:latest`
- `--push`：构建并推送多架构 manifest
- `--dry-run`：仅打印命令（默认行为）

## 测试、检查与 IDL 代码生成

```bash
make test    # 运行全部单元测试（go test ./...）
make check   # 运行架构边界检查与 go vet ./...
make build   # 构建 gateway、im 与 devtoken 二进制
make smoke   # 拉起真实 im + gateway 进程运行端到端冒烟验证
```

修改 `idl/im.thrift` 后，安装固定版本生成器再重新生成 `kitex_gen/`：

```bash
go install github.com/cloudwego/kitex/tool/cmd/kitex@v0.16.3
go install github.com/cloudwego/thriftgo@v0.4.5
make gen
```

## 延伸阅读

- [公共启动层参考](docs/bootstrap.md)
- [架构说明](docs/architecture.md)
- [新增服务步骤](docs/add-service.md)
