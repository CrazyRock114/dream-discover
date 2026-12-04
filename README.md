# 梦境录（Dream Discover）

记录每一个梦，解读每一个谜。一款支持语音/文字录梦、多位解梦师流式 AI 解读与多轮深度追问的跨端梦境日记应用（Web / iOS / Android）。

## 核心特性

- **语音 & 文字录梦**：支持实时录音转文字（火山引擎豆包极速版 ASR）与文字录入，记录梦境情绪与预设/自定义标签。
- **多位解梦师视角**：基于人设蒸馏与结构化分析路径，通过 SSE 实时流式生成深度或精简解梦，支持多轮追问与切换解梦师。
- **梦境时间线与筛选**：按情绪与标签筛选历史梦境，支持分页加载与本地缓存。
- **匿名可用 & 邮箱同步**：首次打开即可匿名使用；通过 6 位邮箱验证码（Resend）无密码登录，登录后自动迁移本机历史梦境至账号。

## 技术架构

基于 `pnpm` Workspaces 的前后端 Monorepo：

```text
dreamdiscover/
├── client/          # Expo 54 + Expo Router 6 + React Native 0.81 + Uniwind (Tailwind CSS v4)
├── server/          # Node.js (ESM) + Express + TypeScript + esbuild + PostgreSQL (postgres.js)
├── eslint-plugins/  # 自定义前端 ESLint 规则（FontAwesome6 校验、Emoji/渐变/Reanimated 约束等）
├── Dockerfile       # Railway 多阶段生产容器构建（含 ffmpeg）
├── railway.toml     # Railway 部署与健康检查配置
└── vercel.json      # Vercel Web SPA 构建、路由重写与缓存/安全响应头配置
```

### 外部依赖服务

| 能力 | 服务 | 关键环境变量 |
|---|---|---|
| 数据库 | Supabase / PostgreSQL | `DATABASE_URL` |
| AI 解梦 | OpenAI 兼容接口（默认 DeepSeek） | `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL` |
| 语音转写 | 火山引擎豆包极速版 ASR（非 MP3/WAV/OGG 依赖 `ffmpeg`） | `VOLCENGINE_API_KEY`、`VOLCENGINE_RESOURCE_ID` |
| 邮箱登录 | Resend + Supabase Auth Admin | `RESEND_API_KEY`、`FROM_EMAIL`、`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` |
| 音频存档（可选） | Cloudflare R2 | `R2_ENDPOINT`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET_NAME` |

## 快速开始

### 环境要求

- Node.js `>= 20`
- pnpm `9.x`（仓库通过 `packageManager` 锁定 `pnpm@9.0.0`）
- `ffmpeg`（仅服务端本地转码 m4a/aac 录音时需要）

### 1. 安装依赖

```bash
pnpm install --frozen-lockfile
```

### 2. 配置环境变量

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

按需填入服务端与前端配置。本地仅浏览界面时，不配置外部密钥也可正常启动服务（健康检查与静态接口可用，涉及数据库/AI/ASR 接口将返回明确错误提示）。

### 3. 启动本地开发

```bash
# 同时启动前后端（后端 9091，前端 Web 8081）
pnpm run dev

# 单独启动后端
pnpm run dev:server

# 单独启动前端（Expo Web）
pnpm run dev:client
```

## 常用脚本

```bash
# 全仓静态校验（client tsc + eslint，server tsc）
pnpm -w lint:all

# 运行全部测试（server + client）
pnpm -w test

# 构建服务端生产包（输出 server/dist/index.js）
pnpm run build

# 导出前端 Web 静态产物（输出 client/dist/）
cd client && CI=1 npx expo export --platform web
```

## 部署说明

- **前端（Vercel）**：自动使用 `vercel.json` 执行 `cd client && npx expo export --platform web`，输出至 `client/dist`，配置了 SPA 路由重写、静态资源长缓存与基础安全响应头。在 Vercel 项目设置中配置 `EXPO_PUBLIC_BACKEND_BASE_URL`。
- **后端（Railway）**：自动使用 `railway.toml` + 多阶段 `Dockerfile`（基于 `node:20-slim` + `ffmpeg`，以非 root `node` 用户运行，开启 `--dns-result-order=ipv4first`），健康检查路径 `/api/v1/health`。

## 开发规范

目录规范、样式约定与依赖管理规则请参见 [AGENTS.md](./AGENTS.md)。
