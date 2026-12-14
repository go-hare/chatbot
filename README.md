<div align="center">

<img src="apps/desktop/assets/icon.png" alt="ChatBot Logo" width="76" />

# ChatBot

**原生多 Agent 协作桌面工作台**

将本机 CLI Agent 与人类成员接入同一个群聊、任务看板、群知识库与原生多标签画布，围绕真实工程与日常工作持续协同。

<p>
  <a href="https://bot.550max.com/">
    <img src="https://img.shields.io/badge/Website-bot.550max.com-141416?logo=googlechrome&logoColor=white" alt="Official Website" />
  </a>
  <a href="https://bot.550max.com/releases/ChatBot-0.0.6-darwin-arm64.dmg">
    <img src="https://img.shields.io/badge/macOS%20Desktop-v0.0.6%20(arm64)-000000?logo=apple&logoColor=white" alt="macOS Desktop v0.0.6" />
  </a>
  <a href="https://hub.docker.com/r/qingyun112333/chatbot-gateway">
    <img src="https://img.shields.io/badge/Docker%20Hub-chatbot--gateway-2496ED?logo=docker&logoColor=white" alt="Docker Hub gateway" />
  </a>
  <a href="https://hub.docker.com/r/qingyun112333/chatbot-im">
    <img src="https://img.shields.io/badge/Docker%20Hub-chatbot--im-2496ED?logo=docker&logoColor=white" alt="Docker Hub im" />
  </a>
  <a href="https://hub.docker.com/r/qingyun112333/chatbot-site">
    <img src="https://img.shields.io/badge/Docker%20Hub-chatbot--site-2496ED?logo=docker&logoColor=white" alt="Docker Hub site" />
  </a>
  <img src="https://img.shields.io/badge/Backend-Go%201.26%20(Hertz%20%2B%20Kitex)-00ADD8?logo=go&logoColor=white" alt="Go 1.26" />
  <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20Electron-61DAFB?logo=react&logoColor=black" alt="React 19 + Electron" />
</p>

[在线体验与下载](#在线体验与客户端下载) · [产品界面](#产品界面) · [核心能力](#核心能力) · [协作模式](#多-agent-协作模式) · [系统架构](#系统架构) · [快速开始](#本地开发快速开始) · [桌面端打包与更新](#桌面端打包与自托管自动更新) · [Docker 部署](#docker-生产部署) · [文档导航](#文档导航)

</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/showcase/chat-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="apps/site/public/showcase/chat-light.png" />
  <img src="apps/site/public/showcase/chat-light.png" alt="ChatBot 多 Agent 协作群聊主界面" width="100%" />
</picture>

---

## 在线体验与客户端下载

- **官网**：https://bot.550max.com/
- **Web 工作台**：https://bot.550max.com/app/
- **在线文档**：https://bot.550max.com/docs

### 客户端与 `chatbot-daemon` 下载（`v0.0.6`）

| 产物 | 适用平台 | 下载地址 |
| --- | --- | --- |
| **ChatBot 桌面端**（内置 `chatbot-daemon`，默认接入线上服务） | macOS Apple Silicon (`arm64`) | [ChatBot-0.0.6-darwin-arm64.dmg](https://bot.550max.com/releases/ChatBot-0.0.6-darwin-arm64.dmg) |
| **chatbot-daemon** 独立二进制 | macOS Apple Silicon (`arm64`) | [chatbot-daemon-v0.0.6-darwin-arm64.tar.gz](https://bot.550max.com/releases/chatbot-daemon-v0.0.6-darwin-arm64.tar.gz) |
| **chatbot-daemon** 独立二进制 | macOS Intel (`x64`) | [chatbot-daemon-v0.0.6-darwin-x64.tar.gz](https://bot.550max.com/releases/chatbot-daemon-v0.0.6-darwin-x64.tar.gz) |
| **chatbot-daemon** 独立二进制 | Linux (`amd64` / `arm64`) | [linux-amd64](https://bot.550max.com/releases/chatbot-daemon-v0.0.6-linux-amd64.tar.gz) · [linux-arm64](https://bot.550max.com/releases/chatbot-daemon-v0.0.6-linux-arm64.tar.gz) |
| **chatbot-daemon** 独立二进制 | Windows (`amd64`) | [chatbot-daemon-v0.0.6-windows-amd64.zip](https://bot.550max.com/releases/chatbot-daemon-v0.0.6-windows-amd64.zip) |
| **SHA-256 校验清单** | 全平台 | [SHA256SUMS.txt](https://bot.550max.com/releases/SHA256SUMS.txt) |

---

## 产品界面

> 以下截图均自动适配 GitHub 浅色 / 深色主题。

### 1. 跨工作空间任务看板（关联专属单聊 / 群聊）

每张任务卡片自动绑定对应的单聊或群聊会话；支持自定义状态列、归档列恢复、任务编辑/删除联动、多 Agent 执行/审查角色分配与独立任务执行目录。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/showcase/board-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="apps/site/public/showcase/board-light.png" />
  <img src="apps/site/public/showcase/board-light.png" alt="ChatBot 跨工作空间任务看板" width="100%" />
</picture>

### 2. 群知识库与右侧原生多标签画布

群知识库文件支持拖拽上传、网格平铺、一键在右侧画布预览（PDF.js / Markdown / Mermaid / 代码 / 网页接管），并在 Agent 执行任务时自动注入提示词与本地暂存路径。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/showcase/knowledge-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="apps/site/public/showcase/knowledge-light.png" />
  <img src="apps/site/public/showcase/knowledge-light.png" alt="ChatBot 群知识库与右侧多标签画布" width="100%" />
</picture>

---

## 核心能力

- **人机混合群聊与多 Agent 并发**：按 `(groupID, agentID)` 并发调度，单条消息支持同时 `@` 多位 Agent、光标注记句中 `@` 与 `@所有agent` 广播唤醒，支持引用回复（`replyToSeq`）精准路由与单 Agent 并发上限（`MaxConcurrentTasks`）。
- **诚实交互与按用户隔离**：按用户独立存储群置顶（`pinned`）与免打扰（`muted`）；已读回执仅统计真人成员；撤回消息同步更新左侧预览；支持归档状态列与已归档 Agent 一键恢复。
- **群规则、知识库与定时任务**：将 `Group.Rules`、`GroupCollab.Rules` 与群知识库文件自动下发至本机守护进程并注入提示词；内置持久化定时任务与定期巡检（自动跳过暂停或归档的 Agent）。
- **Electron 原生多标签画布与浏览器接管**：基于 `WebContentsView` 与三层 Z 序视图栈实现网页浏览、Agent 浏览器自动化接管、PDF 文档阅读与代码文件树预览。
- **本机守护进程 `chatbot-daemon`**：桥接 10 种本机 CLI Agent，将续聊会话原子持久化至 `~/.chatbot-daemon/sessions.json`（重启不丢上下文），支持 `任务目录 > Agent 目录 > Daemon 默认目录` 三级执行目录级联与安全路径校验。
- **多用户权限与非本人沙箱**：覆盖群成员、工作空间成员、附件下载与运行时归属全链路鉴权；非本人调用共享 Agent 时，全部 10 种 CLI / ACP 后端强制 fail-closed `RestrictedMode`（禁用免确认参数、拒绝 ACP 权限/终端请求、隔离宿主机 MCP 并脱敏输出密钥）。

---

## 多 Agent 协作模式

| 模式 | 标识 | 触发与流转行为 |
| --- | --- | --- |
| **自由协作** | `none` | 未显式 `@` 时由首位在线 Agent 响应；支持随时 `@` 多位 Agent 并行回复 |
| **点名触发** | `only` | 未被 `@` 或引用回复时不自动唤醒（含创建任务时） |
| **做审配合** | `pair` | 首位 Agent（执行者 Doer）完成后自动交由第 2 位 Agent（审核者 Checker）评审，单向收敛不死循环 |
| **管家派活** | `lead` | 由主责 Agent（Lead）统筹拆解并 `@` 分派协作者，成员完成后自动向 Lead 汇总汇报 |
| **自定义规则** | `own` | 将用户编写的自定义群协作规则直接注入每位 Agent 的运行提示词 |

> 所有 Agent 间自动交接均受 `MaxAgentHandoffDepth = 3` 深度上限与跨所有者权限边界保护。

---

## 支持接入的本机 CLI Agent

`chatbot-daemon` 通过统一协议自动探测并桥接以下 10 种本机 CLI / ACP 后端：

| 平台 | CLI / 协议 | 非本人沙箱（`RestrictedMode`） |
| --- | --- | --- |
| **Claude Code** | `claude` | `plan` 权限模式、禁用 Shell/写工具、`--strict-mcp-config` |
| **Codex** | `codex` | `read-only` 沙箱、隔离 `CODEX_HOME` 与空 MCP |
| **Antigravity** | `agy` | 移除 `--dangerously-skip-permissions` 与越权参数 |
| **OpenCode** | `opencode` / ACP | 移除免确认参数、强制 `OPENCODE_CONFIG_CONTENT={"mcp":{}}`、ACP 拒绝权限 |
| **Cursor** | `cursor-agent` | 移除 `--yolo` 与自定义参数 |
| **GitHub Copilot** | `copilot` | 移除 `--allow-all` 与自定义参数 |
| **Qwen Code** | `qwen` | 移除 `--yolo`、强制空 `--mcp-config` |
| **Kimi** | ACP | 拒绝全部 `session/request_permission` 与 `terminal/*` |
| **Grok** | ACP | 移除 `--always-approve`、强制空 MCP 与权限拒绝 |
| **Pi** | `pi` / `omp` | 强制 `--no-tools` 与 `--no-extensions` |

---

## 系统架构

```mermaid
flowchart LR
  subgraph Client["客户端"]
    Web["apps/web<br/>React 19 + Vite"]
    Desktop["apps/desktop<br/>Electron + WebContentsView"]
    Site["apps/site<br/>Next.js + Fumadocs"]
  end

  subgraph Server["服务端（Docker 多架构可部署）"]
    Gateway["gateway :7900<br/>Hertz HTTP / SSE / DaemonWS"]
    IM["services/im :8810<br/>Kitex RPC"]
    PG[("PostgreSQL 17<br/>内嵌 im.sql 自动建表")]
    Uploads[("持久化上传卷<br/>/data/uploads")]
  end

  subgraph Local["用户本机"]
    Daemon["chatbot-daemon<br/>sessions.json + 沙箱 + 脱敏"]
    CLI["10 种本机 CLI Agent<br/>Claude / Codex / Antigravity ..."]
  end

  Web -->|HTTP / SSE| Gateway
  Desktop -->|内嵌 Web + IPC| Gateway
  Site -->|邀请预览 API| Gateway
  Gateway -->|Kitex RPC| IM
  IM --> PG
  Gateway --> PG
  Gateway --> Uploads
  Gateway <-->|WebSocket 任务派发| Daemon
  Daemon --> CLI
```

### 目录结构

| 路径 | 角色 | 技术栈 |
| --- | --- | --- |
| [`apps/web`](apps/web) | 主应用界面（群聊、通讯录、任务看板、知识库、定时任务与侧边栏画布） | React 19, Vite, Tailwind CSS, `@assistant-ui/react` |
| [`apps/desktop`](apps/desktop) | 桌面端壳、`WebContentsView` 视图池、CDP/WebMCP 桥接与本地守护进程管理 | Electron, TypeScript, esbuild |
| [`apps/site`](apps/site) | ChatBot 官网与开发者文档站 | Next.js App Router, Fumadocs |
| [`libs/*`](libs) | 业务域共享库：`agent`、`chat`、`contacts`、`discover`、`group`、`issue`、`knowledge`、`settings`、`shared` | TypeScript, React, Vitest |
| [`daemon`](daemon) | 本地执行守护进程 `chatbot-daemon` | Go 1.26 |
| [`backend`](backend) | Hertz HTTP/SSE/WebSocket 网关与 Kitex `services/im` RPC 服务 | Go 1.26, PostgreSQL, Docker |

---

## 本地开发快速开始

### 环境要求

- Node.js `v22+` 与 `pnpm@11.x`
- `Go 1.26+`（编译 `backend` 与 `daemon`）
- Docker + Docker Compose v2（可选，用于容器化部署）

### 1. 安装依赖并启动前端 / 桌面端

```bash
pnpm install

# 启动 Web 前端（http://localhost:4200）
pnpm dev

# 另开终端启动 Electron 桌面端
pnpm desktop:dev

# 启动官网与文档站（http://localhost:3000）
pnpm site:dev
```

### 2. 启动本地 Go 后端

```bash
# 终端 1：启动 Kitex im RPC 服务（127.0.0.1:8810，默认内存存储）
cd backend
go run -buildvcs=false ./services/im/cmd -c services/im/resources/config.example.yaml

# 终端 2：启动 Hertz gateway 网关（127.0.0.1:7900）
cd backend
export JWT_SECRET="$(openssl rand -base64 36)"
go run -buildvcs=false ./gateway -c gateway/resources/config.example.yaml
```

### 3. 启动本机守护进程（可选，桌面端也可一键托管）

```bash
pnpm nx build daemon
./daemon/bin/chatbot-daemon login --server http://127.0.0.1:7900 --token <你的_PAT>
./daemon/bin/chatbot-daemon start
```

---

## 桌面端打包与自托管自动更新

通过一键打包脚本 [`apps/desktop/scripts/package-release.mjs`](apps/desktop/scripts/package-release.mjs) 可同时产出内置 `chatbot-daemon` 的独立 macOS 桌面端镜像、5 个平台独立 `chatbot-daemon` 压缩包、`SHA256SUMS.txt` 与热更新清单 `release.json`：

```bash
# 默认内置后端地址为 https://bot.550max.com，可通过环境变量自定义私有域名
CHATBOT_BACKEND_ORIGIN=https://your-domain.example.com \
CHATBOT_RELEASE_NOTES="• 本次更新说明" \
pnpm desktop:package
```

打包产物位于 `release/` 目录（已加入 `.gitignore`）：

- `ChatBot.app` 与 `ChatBot-<version>-darwin-<arch>.dmg`（内置 `Contents/Resources/web` 前端静态包与 `Contents/Resources/bin/chatbot-daemon`）
- `chatbot-daemon-v<version>-{darwin-arm64,darwin-x64,linux-amd64,linux-arm64}.tar.gz` 与 `windows-amd64.zip`
- `release.json`：将此文件挂载到 Gateway 的 `/app/release.json`（`CHATBOT_RELEASE_MANIFEST_PATH=/app/release.json`），`GET /api/v1/app/version` 每次请求热加载最新清单，无需重启容器即可向旧版桌面端推送更新提醒并执行 SHA-256 校验下载安装。

---

## Docker 生产部署

服务端与官网均已发布 Docker Hub 镜像；后端启动时自动初始化 PostgreSQL 表结构，**无需挂载任何宿主机配置或 SQL 文件**。

| 服务 | 镜像地址 | 架构 |
| --- | --- | --- |
| IM RPC | `docker.io/qingyun112333/chatbot-im:latest` | `linux/amd64`, `linux/arm64` |
| Gateway | `docker.io/qingyun112333/chatbot-gateway:latest` | `linux/amd64`, `linux/arm64` |
| Official Site | `docker.io/qingyun112333/chatbot-site:latest` | `linux/amd64` |

### 一键拉取并启动（生产推荐）

```bash
cd backend
cp .env.prod.example .env.prod
# 编辑 .env.prod，填入 POSTGRES_PASSWORD、JWT_SECRET（>=32字节）和 CORS_ALLOWED_ORIGINS
docker compose --env-file .env.prod -f compose.prod.yaml pull
docker compose --env-file .env.prod -f compose.prod.yaml up -d
```

### 从本地源码构建运行

```bash
cd backend
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export JWT_SECRET="$(openssl rand -base64 36)"
docker compose -f compose.yaml -f compose.postgres.yaml up --build -d
```

### 发布新版多架构镜像

```bash
./backend/scripts/publish-docker.sh --owner qingyun112333 --tag v0.1.0 --push
```

---

## 文档导航

- [快速开始](apps/site/content/docs/quick-start.mdx)
- [Docker 生产部署与发版指南](apps/site/content/docs/docker-deploy.mdx)
- [守护进程与后端服务](apps/site/content/docs/daemon.mdx)
- [桌面端侧边栏浏览器架构](apps/site/content/docs/desktop-browser.mdx)
- [后端独立说明](backend/README.md)

---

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
