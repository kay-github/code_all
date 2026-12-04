# AGENTS.md

## Project Overview

- 项目名称：大杂烩工具站。
- 当前核心功能：首页当前 15 个工具入口，以 A 股投研看板为主（入口以 `assets/site-defaults.js` 为准）；网格交易管理器和临时笔记本保留。资金面历史档案只在每日盘面数据内页保留链接，首页不展示。指数波浪跟踪已下线（`/waves` 返回 `410`），错别字校对已下线（`/api/proofread` 返回 `410`），相关代码和文档仅作历史保留。
- 前端入口：`index.html`、`tools/grid-trading-manager/index.html`；行情页面按 `assets/site-defaults.js` 注册。
- 网格交易源码：`apps/grid-trading-manager/`；构建产物复制到 `tools/grid-trading-manager/index.html`。
- 线上 API：Vercel Serverless Functions，包括 `api/stock.js`、`api/volume.js`、`api/investment-market.js`、`api/health.js`、`api/grid/*`、`api/site/*`。
- 线上域名：`https://1.688680.xyz/`。
- GitHub 推送到 `main` 后，Vercel 会自动部署生产环境。

## Current Correction Pipeline

- 前端始终请求同源接口 `/api/proofread`，不要在前端直连模型服务。
- `api/proofread.js` 优先调用大模型（OpenAI 兼容接口），`lib/modelProofreader.js` 内置多提供商顺序故障转移：讯飞 → 智谱 → 硅基流动 → 阿里云百炼 → Google Gemini。某家 401/403/429/超时/宕机时自动切换并短暂冷却。
- `lib/modelProofreader.js` 封装提供商注册表、模型调用、prompt 和响应清洗。
- `lib/proofreader.js` 保留内置中文错词规则，作为模型不可用时的兜底。
- 模型返回修正文后，后端用 diff 生成 `corrections`，前端据此把原文错误字/标点标红。
- 典型验证句：`反映物业不足为，要求物业旅行指责` 应修正为 `反映物业不作为，要求物业履行职责`。

## Grid Trading Manager

- 未登录可以离线使用，登录只增加云备份和多设备同步；前端只请求同源 `/api/grid/`，不接 Workbuddy 服务。
- 用户名和密码开放注册，恢复码只在注册/重置成功时显示一次。各账号在本机按用户 ID 分键，服务端按已验证会话隔离私有 Blob 快照。
- 同步使用版本号和 Blob ETag 条件写入；两端冲突交给用户选择，不自动合并。原 Workbuddy 账号和数据不迁移。
- 修改前端后运行 `npm test` 和 `npm run build`（目录 `apps/grid-trading-manager`），再复制 `dist/index.html` 到 `tools/grid-trading-manager/index.html`。

## Data Pipeline

- 所有行情数据页的时效分组、状态机、刷新契约和迁移清单见 [数据管道与时效契约](docs/data-pipeline.md)。新增数据任务必须先在该文档登记分组和 SLA。
- 刷新必须幂等：先算 `expected`（最近应更新交易日），`asOf >= expected` 直接返回 `current`；参考 `lib/sectorRotation.js` 的 `refreshStoredSnapshot()`。
- 行情页面必须区分 `current / refreshing / source_pending / failed` 四态；禁止静默失败，抓数或校验失败要让 workflow 变红并 Pushplus。
- P0 样板：`/wave` 与 `/tools/fund-dragon-recovery/` 已接 `status.json` 和共享 badge；新页面复用 `assets/data-status.js`，状态文件与页面同源。
- 快照写 Vercel Blob（`investment/{job}/v1.json`），仓库 JSON 只做 seed/fallback；不要为日常数据更新提交 `main` 触发整站部署。
- 触发器三条腿：Vercel Cron 预热、GitHub schedule 兜底、页面读时补刷。不要假设 GitHub schedule 准点，实测延迟 9–18 小时。
- 巡检：`scripts/market-watchdog.mjs` + `.github/workflows/market-watchdog.yml` 每小时比对已发布数据日，落后时用 `workflow_dispatch` 叫醒对应任务。个人服务器的 `CodeAll-Market-Watchdog` 在关键时间窗补触发，运行与核验见数据管道文档。新增数据任务同时登记到 `scripts/market-watchdog.mjs` 的 `JOBS`。
- Hobby 计划有 12 个 Serverless Function 上限；新增任务走 `api/jobs.js` router，不要一个任务一个函数。
- 全市场重计算（逃顶、周期镜像）留在 GitHub Actions；轻量日线计算优先迁 Vercel Function。

## Quick Space Notes

- 笔记源码与 CI 在 `apps/notes/` 和 `.github/workflows/notes-ci.yml`。笔记使用 Next.js、PostgreSQL 和私有 Vercel Blob，应用路径为 `/notes`。
- 发布沿用 `myapp-note` Vercel 项目的生产数据库、密码、会话密钥和加密密钥。普通构建只生成应用。生产迁移与域名切换按 `apps/notes/README.md` 验证。

## Environment And Secrets

- 不要把 API Key、APISecret、APPID、token、cookie 或任何私密配置写入仓库。
- 模型提供商配置只放在 Vercel 环境变量中：
  - 讯飞：`XFYUN_API_KEY`、`XFYUN_OPENAI_BASE_URL`、`XFYUN_MODEL`、`XFYUN_LORA_ID`
  - 智谱：`ZHIPU_API_KEY`、`ZHIPU_MODEL`（默认 `glm-4-flash-250414`）
  - 硅基流动：`SILICONFLOW_API_KEY`、`SILICONFLOW_MODEL`
  - 阿里云百炼：`DASHSCOPE_API_KEY`、`DASHSCOPE_MODEL`
  - Google Gemini：`GEMINI_API_KEY`、`GEMINI_BASE_URL`、`GEMINI_MODEL`
  - 顺序与冷却：`TYPO_PROVIDER_ORDER`、`TYPO_QUOTA_COOLDOWN_MS`、`TYPO_FAILOVER_COOLDOWN_MS`
- `.vercel/`、`.env*`、`.venv/` 等本地文件不要提交。
- 网格交易云备份的 `BLOB_READ_WRITE_TOKEN` 和 `GRID_SESSION_SECRET` 只放在 Vercel Production 环境变量中。
- 如果密钥在聊天、日志或截图中暴露，应提醒用户去平台控制台轮换密钥。

## Development Principles

- 新页面和功能 UI 以 333 投资理论为样板。设计或修改界面前阅读 [工具站 UI 规范](docs/ui-design.md)，复用共用主题变量和已有交互模式。
- 优先用最少、最直接的代码解决问题，避免引入框架、构建链或复杂状态管理。
- 不要为了兼容未知场景增加大量抽象；确有产品需要时再扩展。
- 保持前端接口稳定：优先在 `/api/proofread` 后端内部替换能力。
- 前端只负责输入、发起校对、展示结果、标红原文错误和复制结果。
- 后端负责模型调用、规则兜底、错误处理和高亮范围生成。
- 修改功能时尽量补充或更新测试，尤其是用户明确提出的错句。
- 不要提交无关文件；当前可能存在无关未跟踪目录，提交前务必检查 `git status`。

## Useful Commands

- 运行规则和 diff 测试：`node tests/proofreader.test.js`
- 运行模型调用封装测试：`node tests/modelProofreader.test.js`
- 运行 API 集成测试：`node tests/apiProofread.test.js`
- 运行网格账号与数据隔离测试：`node --test tests/gridService.test.js`
- 运行巡检规则测试：`node --test tests/marketWatchdog.test.mjs`
- 本地演练一次巡检（不补跑、不推送）：`node scripts/market-watchdog.mjs --dry-run`
- Vercel 构建验证：`vercel build --yes`
- 查看线上部署：`vercel ls --scope chenxiaokais-projects`
- 查看生产环境变量列表：`vercel env ls --scope chenxiaokais-projects`

## Deployment Notes

- 提交前至少运行相关 Node 测试；涉及 Vercel API 时运行 `vercel build --yes`。
- 推送到 GitHub 后等待 Vercel 生产部署 `Ready`，再验证公开域名。
- 如果 `git push` 因全局本地代理 `127.0.0.1:10808` 不可用失败，可仅对单次命令禁用代理：
  - `git -c http.proxy= -c https.proxy= push origin main`
- 不要修改用户全局 Git 配置，除非用户明确要求。

## Product Behavior To Preserve

- 空输入时提示用户输入文本。
- 校对中禁用主按钮并显示加载状态。
- 校对完成后展示 toast，让用户感知操作完成。
- 下方显示修正后的完整文本。
- 上方原文中把本次发现的疑似错字或错误标点标红。
- 如果未发现错误，返回原文并提示未发现明显错误。
