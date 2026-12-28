# 大杂烩工具站

移动端优先的轻量工具站，线上地址为 <https://1.688680.xyz/>。

> 文档状态：本 README 的部分章节为历史存档；错别字校对已下线（`/api/proofread` 返回 `410`）。当前工具入口以 `assets/site-defaults.js` 为准，数据任务以 [数据管道与时效契约](docs/data-pipeline.md) 为准。

## 首页发布

修改 `scripts/home-template.html` 或首页引用的主题、样式、目录、卡片和导航源码后，执行 `npm run build:home`，一起提交生成的 `index.html` 和 `vercel.json`。用 `node --test tests/homePerformance.test.cjs` 检查产物及内容安全策略。公开首页在浏览器缓存 5 分钟。后台和行情接口独立设置缓存。

## 功能下线记录

2026-12-01，站点维护者下线了「指数波浪跟踪」独立页。首页和工具列表已移除入口，旧工作区链接 `/?tool=waveTracker` 会回到工具站首页，原独立页 `/waves` 和 `/tools/wave-tracker/` 返回 `410 Gone`。原定每日更新和个股快照的两个 workflow 已移除，源码与研究数据保留在 `apps/wave-tracker/` 和 `tools/wave-tracker/data/`，仅供本地研究；见 [项目进度记录](docs/project-status.md#2026-12-01-下线指数波浪跟踪)。

2026-12-01，站点维护者下线了「股票回撤研究室」独立页。首页和工具列表已移除入口，旧工作区书签会打开首页，原独立页返回 `410 Gone`。首页静态资源已加版本号，避免旧缓存继续显示入口；见 [项目进度记录](docs/project-status.md#2026-12-01-下线股票回撤研究室)。

2026-12-01，站点维护者主动下线并关闭了「双色球追踪」独立功能页。首页和工具列表已移除入口，原独立页及其开奖接口返回 `410 Gone`。旧工作区书签会回到工具站首页。见 [项目进度记录](docs/project-status.md#2026-12-01-主动下线双色球追踪)。

## 最新关键进度（截至 2026-09-30）

网格交易管理器已于 2026-09-29 完成 Vercel 独立部署：首页入口直接打开本站页面，注册、登录、恢复密码和云备份均使用同域接口，不再依赖 Workbuddy。任何人都可注册，各账号的本机缓存与云端快照分别隔离。

迁移同时修复了本地保存失败未提示、账号切换可能混用数据，以及切换账号时恢复码未清除的问题。2026-09-30 复查生产部署为 `Ready`，首页、两项工具页面和健康接口均返回 `200`；未登录访问网格账号与数据接口返回 `401`。核心功能验收、已确认决策和当前限制见 [项目进度记录](docs/project-status.md)。

首页和侧栏按分类展示工具。工作台保留已打开工具的页面状态，切换时可以继续先前的操作。

新页面和功能的配色、布局、状态和验收标准见 [工具站 UI 规范](docs/ui-design.md)。

- **投资交易**包含 333 投资理论和网格交易管理器。
- **效率工具**包含主站 `/notes` 的临时笔记本，原域名继续服务。
- **市场研究**包含量能观察台、光通信跌幅榜和国家队 ETF 追踪。

## 333投资理论

- **分析**分为基本面、技术面、情绪面。基本面展示宽基指数（含中证全指）的收盘点位、PE（TTM）与 PB（LF）及分位走势。卡片并排显示近 10 年和全部历史分位及差值。图表口径和走势范围分别选择，走势默认显示全部可用历史，可切换近 1、3、5、10 年。Vercel 每半小时补查易方达估值（北京时间 15:20–次日 01:50、07:20–09:50），直接发布到线上缓存。GitHub Actions 保留静态快照兜底。收盘点位先于估值公布时，页面标明尚待发布的指数。技术面包括拥挤度、K 线风险提示和国家队 ETF 份额摘要。
- **目标**分为时间提醒、点位目标和期限计划，三类共用短期、中期和远期。时间可指定日期或若干天、周、月后。已绑定微信推加的账号可在目标同步后启用一次性后台提醒。Vercel Schedules 每 15 分钟计划巡检，GitHub Actions 提供备用调用。A 股按交易时段及日终报价检查，周末仍检查时间与新鲜的跨市场行情。Vercel 调度路由使用生产环境的 `CRON_SECRET`。
- **仓位**按持有人核算。现金仓、机动仓、底仓默认各 30%，未分配的 10% 可按百分点划入指定仓位。该操作调整目标比例。历史基础仓股票见持仓明细。

访客账本保存在浏览器，可导出或恢复 JSON。登录网格交易账号后自动加载 333 云账本，改动先保存在本机，再自动同步。恢复网络后重试，两端存在不同改动时由用户选择保留的版本。333 和网格数据分别存储。

「收益图」可预览和下载当前持有人的 PNG 快照，持仓明细可选。完整 JSON 和云备份包含账号下的所有持有人。

## 首页入口管理

后台地址：<https://1.688680.xyz/admin>。可修改网站名称和简介，新增、删除、排序、隐藏入口，编辑名称、描述、链接、文字图标、配色，以及是否新窗口打开。每个入口可直接上传图片作为图标，上传后显示预览，点击「保存更改」后首页生效；支持移除图片恢复文字图标，也保留可选图片链接。首页保持原有默认入口作为网络故障时的兜底。

前端只调用同源 `/api/site/auth`、`/api/site/config` 和 `/api/site/image`。配置、登录限流和会话保存在已有 Vercel 私有 Blob 的独立 `tool-site/` 路径，不影响网格账号或工作门户。公开配置接口只返回显示中的入口；后台完整配置和写入操作需要有效会话。并发编辑通过版本号和 ETag 检查，冲突时要求重新加载。

图片上传支持 JPG、PNG、WebP、GIF 和 AVIF，原文件最大 10 MB、4000 万像素。浏览器先将图片压缩至最长边 256 像素，再上传；服务端校验登录、CSRF、请求来源、文件大小、真实格式和尺寸，并使用 Sharp 重新编码为 WebP、清除元数据。动态图仅取首帧。服务器接收的压缩文件最大 2 MB，不接受 SVG 或脚本。图片以内容哈希存入私有 Blob 的 `tool-site/icons/`，通过同源图片接口公开读取，接口不能访问其他私有文件。重复内容复用同一地址；更换或移除图片只解除入口关联，保留旧文件避免影响其他使用同图的入口。

仅在 Vercel Production 中配置 `SITE_ADMIN_PASSWORD_HASH` 和 `SITE_SESSION_SECRET`，另需已有的 `BLOB_READ_WRITE_TOKEN`。密码区分大小写，不做空格或大小写转换；不在代码中设置默认密码。哈希格式为 `scrypt:32768:<16字节盐的hex>:<32字节派生密钥的hex>`，scrypt 使用 N=32768、r=8、p=1，盐按 hex 文本作为输入；会话密钥至少 32 个字符，建议使用 32 字节随机值的 hex。所有密钥或哈希均不可提交。修改哈希或会话密钥会使已有会话失效。

登录限制跨函数实例共享：每 IP 每 15 分钟最多 8 次失败尝试，全站每 15 分钟最多 40 次尝试。成功登录重置该 IP 的失败计数，但保留全站计数。会话 4 小时过期，退出会在服务端撤销；令牌仅通过 `__Host-` 前缀的 Secure、HttpOnly、SameSite=Strict Cookie 传递。写入另有严格同源校验和 CSRF 令牌，页面设置 CSP、禁止嵌入和搜索收录。后台认证只接受主域名 `1.688680.xyz`，本地测试允许 localhost/127.0.0.1。

验证：`npm run test:site`，发布前执行 `vercel build --yes`。固定密码仍应保密；若泄露，需重新生成哈希并更新生产环境变量，然后重新部署。

## 股票回撤研究室（本地维护）

独立页已下线。源码和本地运行仍可使用，运行命令为 `npm run dev:stocks`，测试命令为 `npm run test:stocks`。本地启动与算法说明见 [股票回撤研究室文档](tools/stock-rebound-lab/README.md)。

## 指数波浪跟踪（本地维护）

独立页已下线，不再提供线上每日更新。研究脚本保留在 [apps/wave-tracker](apps/wave-tracker/README.md)，历史快照在 `tools/wave-tracker/data/`；原 `wave-tracker-daily` 和 `stock-wave-daily` workflow 已移除，避免继续为空页面推送数据。

## 错别字校对

校对工具是本站的核心功能，支持两个模式：

- `typo`：修正错别字、同音或形近误写、多字漏字和明显错误标点。
- `deep`：在 `typo` 基础上，最小化修正逻辑不通和重复表达；不做润色、扩写或改变原意。

前端只调用同源 `/api/proofread`。服务端依次尝试已配置的大模型，所有模型失败时自动回退到内置中文错词规则；结果包含修正文和原文高亮所需的 `corrections`。

更完整的接口、模型和监控说明见 [docs/typo-proofreader/README.md](docs/typo-proofreader/README.md)。

## 网格交易管理器

源码和构建说明见 [apps/grid-trading-manager/README.md](apps/grid-trading-manager/README.md)。前端构建为单文件，发布文件是 `tools/grid-trading-manager/index.html`；账号与云备份使用同源 `/api/grid/` 接口。

## 运行与验证

```bash
vercel dev

node tests/proofreader.test.js
node tests/modelProofreader.test.js
node tests/apiProofread.test.js
node tests/proofreadMonitor.test.js
node --test tests/gridService.test.js
# 网格交易前端：在 apps/grid-trading-manager 中运行 npm test && npm run build
vercel build --yes
```

## 部署与配置

推送到 GitHub `main` 后，Vercel 会自动部署；也可以使用 `vercel --prod --yes` 直接发布。模型密钥、监控密钥和通知配置只放在 Vercel 环境变量或 GitHub Actions Secrets 中，绝不写入仓库。

`@vercel/blob` 用于校对服务监控状态和网格交易管理器的私有账号快照。网格交易的 `BLOB_READ_WRITE_TOKEN`、`GRID_SESSION_SECRET` 仅放在 Vercel Production 环境变量中。
