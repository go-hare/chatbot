# ChatBot

ChatBot 是一个原生多 Agent 协作桌面工作台 Monorepo。它将本机 CLI Agent 与人类成员接入同一群聊、群知识库、任务看板与右侧原生多标签画布，后端基于 Go（Hertz + Kitex）构建并提供多架构 Docker 镜像。

## 核心能力

- **多 Agent 并发与协作模式**：按 `(groupID, agentID)` 并发执行，支持多 `@提及`、`@所有agent` 广播、`replyToSeq` 路由，以及 `none`、`only`、`pair`（Doer 到 Checker 自动交接）、`lead` 与 `own`（自定义规则）协作模式（`MaxAgentHandoffDepth = 3`）。
- **人机群聊与状态隔离**：按用户隔离群聊置顶（`pinned`）与免打扰（`muted`），仅统计真人的已读回执，支持归档状态与已归档 Agent 恢复。
- **群规则、知识库与任务看板**：将群规则与群知识库注入 Agent 提示词；支持任务看板卡片编辑、删除以及与绑定群聊的状态同步。
- **多工作空间权限控制**：覆盖群成员权限、工作空间成员权限、上传文件下载隔离与邀请链接管理。
- **Electron 桌面侧边栏画布**：基于 `WebContentsView` 与三层视图栈支持网页浏览、Agent 自动化接管、PDF.js 阅读以及 Markdown、Mermaid 与代码预览。
- **本机守护进程 `chatbot-daemon`**：桥接 `claude`、`codex`、`antigravity`、`opencode`、`cursor`、`copilot`、`qwen`、`kimi`、`grok`、`pi` 共 10 种本机 CLI；将续聊会话持久化至 `~/.chatbot-daemon/sessions.json`；支持任务 / Agent / 守护进程三级工作目录安全校验、全 10 后端非所有者 fail-closed `RestrictedMode` 沙箱与输出密钥脱敏。

## 目录结构

| 路径 | 角色 | 技术栈 |
| --- | --- | --- |
| `apps/web` | 主应用界面（群聊、通讯录、任务看板、知识库、定时任务与侧边栏画布） | React 19, Vite, Tailwind CSS, `@assistant-ui/react` |
| `apps/desktop` | 桌面端壳、`WebContentsView` 视图池、CDP/WebMCP 桥接与本地守护进程管理 | Electron, TypeScript, esbuild |
| `apps/site` | ChatBot 官网与开发者文档站 | Next.js App Router, Fumadocs |
| `libs/*` | 按业务域划分的共享库：`agent`、`chat`、`contacts`、`discover`、`group`、`issue`、`knowledge`、`settings`、`shared` | TypeScript, React, Vitest |
| `daemon` | 本地执行守护进程 `chatbot-daemon` | Go 1.26 |
| `backend` | Hertz HTTP/SSE/WebSocket 网关与 Kitex `services/im` RPC 服务 | Go 1.26, PostgreSQL, Docker |

## 本地开发快速开始

### 环境要求

- Node.js `v22+`
- `pnpm@11.x`
- `Go 1.26+`（编译 `daemon` 与 `backend`）
- Docker + Docker Compose v2（可选，用于容器化启动后端）

### 安装与启动

```bash
# 1. 安装工作区依赖
pnpm install

# 2. 启动 Web 前端（默认监听 http://localhost:4200）
pnpm dev

# 3. 另开终端启动 Electron 桌面端（加载本地 Web 开发服务）
pnpm desktop:dev

# 4. 启动官网与文档站点
pnpm site:dev
```

其他常用构建命令：

```bash
pnpm desktop:start      # 构建 Web 与桌面端并启动
pnpm nx build daemon    # 构建本机守护进程 daemon/bin/chatbot-daemon
pnpm site:build         # 构建文档站点
```

### 启动本地 Go 后端（内存模式）

```bash
# 终端 1：启动 Kitex im RPC 服务（127.0.0.1:8810）
cd backend
go run -buildvcs=false ./services/im/cmd -c services/im/resources/config.example.yaml

# 终端 2：启动 Hertz gateway 网关（127.0.0.1:7900）
cd backend
export JWT_SECRET="$(openssl rand -base64 36)"
go run -buildvcs=false ./gateway -c gateway/resources/config.example.yaml
```

## Docker 生产部署

后端已发布 `linux/amd64` 与 `linux/arm64` 多架构 Docker Hub 镜像（`docker.io/qingyun112333/chatbot-im:latest` 与 `docker.io/qingyun112333/chatbot-gateway:latest`），启动时自动初始化 PostgreSQL 表结构，无需挂载宿主机配置或 SQL 文件。

```bash
cd backend
cp .env.prod.example .env.prod
# 编辑 .env.prod，设置 POSTGRES_PASSWORD 与至少 32 字节的 JWT_SECRET
docker compose --env-file .env.prod -f compose.prod.yaml pull && docker compose --env-file .env.prod -f compose.prod.yaml up -d
```

从本地源码构建并搭配 PostgreSQL 运行：

```bash
cd backend
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export JWT_SECRET="$(openssl rand -base64 36)"
docker compose -f compose.yaml -f compose.postgres.yaml up --build -d
```

详细配置、多架构发布脚本 `backend/scripts/publish-docker.sh` 与远程 `chatbot-daemon` 连接说明见 [backend/README.md](backend/README.md) 与 [apps/site/content/docs/docker-deploy.mdx](apps/site/content/docs/docker-deploy.mdx)。

## 测试与验证

```bash
# 前端工作区（根目录）
pnpm typecheck
pnpm lint
pnpm test

# 后端服务（backend 目录）
cd backend && make check && make test && make smoke

# 本机守护进程（daemon 目录）
cd daemon && make check && make test
```
