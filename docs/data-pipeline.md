# 数据管道与时效契约

> 2026-12-28 指数估值更新与光通信周期观察已下线，工作流移到 docs/retired-workflows/，保留源码及历史数据。333 估值历史仅可读取。光通信跌幅榜照常更新，光模块双龙仓位回补按需手动更新。

> 2026-12-27 金融工具调整。333 收盘估值文件、板块拥挤度、双创 ETF 策略、市场多空观点、大阳线回撤名单、周期镜像、产业温度计已从日常入口和自动任务移除。历史数据、源码和手动脚本保留，旧运行说明仅供追溯。宽基变盘已下线，逃顶雷达与逃命顶独立保留。板块轮动和前瞻对照共用 sector-rotation 调度。巡检微信仅在指定检查点或显式要求通知时发送异常，普通小时巡检和服务器演练不会发汇总。QDII 每日检查频率不变，仅时间戳变化时不重新部署。国家队 ETF 四项巡检、个人服务器和 GitHub 双端采集均保留。


更新时间：2026-12-04（北京时间）
状态：方案已定，P0 代码已落地待推送验证。本文同时写「现状」「目标」和「P0 落地记录」；未打勾的条目仍是目标，不要把目标时间当成已实现。
决策：采用混合方案——7 个当晚 23:00、5 个次日 08:30、1 个实时、1 个待定、2 个用户数据。

### 2026-12-28 午盘保障

个人服务器独立任务 CodeAll-Pulse-Morning 在北京时间 11:40 采集，11:55、12:15、12:35 缺档才重试。GitHub 11:55 后兜底。两端提交前先检查 main，已有当日午盘即退出。12:45 检查通过独立标签和 GitHub 定时触发，确认当日开市且仍缺档才通知一次。采集使用独立目录和 Python 环境，失败时保留原始样本。禁止用收盘行情回填午盘。

### 2026-12-28 板块轮动与前瞻对照

同一任务生成 snapshot.json 与 trial-state.json。初始前瞻账本由 11 月 27 日的锁定计划及真实日线回放至 12 月 25 日，后续逐日递推。两者日期一致才一起提交，旧 Blob 原样保留。原 GET 接口只读部署文件。下文涉及轮动使用 Blob 的说明为迁移前记录。

### 2026-12-28 辅助数据及手动更新

全市场 ETF 背景独立于国家队 15 只正式份额。深圳代码先去两端空白，再核验日期、份额、唯一性。周一至周六个人服务器 10:10 主动触发，10:42、11:35 巡检补缺，GitHub 定时兜底。两融周五数据到下周一 11:20 再判断是否延迟，国家队周六复核维持原时点。逃顶控制台在没有直接触发权限时提供 GitHub 工作流入口。

## 1. 背景

首页工具入口以 assets/site-defaults.js 为准，行情数据由以下链路产生：

1. **GitHub Actions + Python**：抓数、计算、提交 JSON 到 `main`，Vercel 自动部署。
2. **GitHub Actions 当闹钟 + Vercel Function**：workflow 只 POST 刷新接口，计算和存储都在 Vercel，例如板块轮动。

> 2026-12-27 暂停 333 估值云端和 GitHub 收盘文件任务，移除对应巡检。默认估值接口仍可读取已保存的收盘文件，不访问 Blob。旧的已授权 scheduled=1 刷新请求返回 valuation-refresh-paused。需要核对已有云快照时可在估值 GET 请求中指定 source=cloud，返回值的 source 字段标明实际来源。
>
> 333 账本首次同步、版本冲突和写入结果不明时先拉取核对。已核对版本的后续编辑直接按原版本条件上传，服务端仍校验账号、版本和 ETag。连接失败后按 30 秒、2 分钟、10 分钟、30 分钟退避，后台页面延后到可见时再试。可从「账本与备份」手动同步或导出 JSON。
>
> 减少重复告警时保留数据验收与原定时计划。QDII 数据提交不接收标签触发。国家队 ETF 分时缺档时，巡检仍报告缺档并按原窗口补跑。巡检对无输入参数的工作流检查最近一次主分支运行，失败后 2 小时内暂缓额外补跑，强制补跑可越过。国家队 ETF 分项任务不应用此冷却。

> 2026-12-27 暂停 333 目标自动提醒。移除 Vercel 和 GitHub 定时触发，个人服务器停用 CodeAll-333-GoalChecks。原有目标、账本和提醒设置保留。目标页仍可手动检查行情，GitHub 手动运行仅做 dryRun（需 Blob 可用），不再触发 ETF 补采。接口对其他已授权的提醒请求在读库前返回 reminders-paused。恢复 Blob 不会自动启用提醒。今后如需恢复，先评估读取预算，再同步调整接口、页面暂停提示和调度。

三套并存带来三个问题：

- 同一份数据可能有两个写入路径，页面读哪份不明确。
- GitHub schedule 实测延迟 9–18 小时，页面文案却承诺 15:10。
- 主升浪的异常被 `try/except` 吞掉，workflow 仍显示 success。

2026-12-01 观测（P0 改造前）：逃顶 05:21、周期镜像 04:17、产业温度 06:24、板块轮动 05:39、国家队 10:48 才更新；pulse 收盘版 20:45；主升浪和双龙停在 11-27。实际节奏已经是「次日」，和页面承诺不一致。

## 2. 设计原则

1. **状态收敛，而不是日程表**：每个数据集定义 `expected`（最近应更新的交易日）。刷新先比较 `asOf`，够了就 no-op。
2. **任意触发**：Vercel Cron、GitHub schedule、页面读时补刷，三条腿互不依赖。触发器只负责叫醒，不负责正确性。
3. **单一写入**：一份数据只有一个 writer；仓库 JSON 只做 seed/fallback。
4. **状态可见**：`current / refreshing / source_pending / failed` 四态；页面必须显示数据日和生成时间。
5. **失败不静默**：抓数、校验、写入失败必须让 workflow 变红，并 Pushplus。

## 3. 时效分组（混合方案）

### 3.1 当晚 23:00（7 个）

| 页面 | 路径 | 主要数据 | 现状（2026-12-01） |
| --- | --- | --- | --- |
| 趋势买卖点 | `/trend` | 指数/ETF 日线、信号 | 页面数据日 12-01；`signals.json` 含 12-01；默认创业板、持有视角 |
| 主升浪发现器 | `/wave` | 17 只 ETF 日线 | P0 交易日校验、东财与腾讯双源、最近 60 日连续性检查，主升浪仅收盘启动预警合并发送 |
| A股板块轮动 | `/tools/sector-rotation/` | 行业日线 100 日 | `asOf=11-30`，12-01 05:39 生成 |
| 资金面 | `/pulse` | 指数、情绪、资金 | 收盘版 11-30 20:45；午盘 12-01 |
| 资金面历史 | `/pulse/history` | pulse 归档 | 已收录 12-01 |
| 光模块双龙 | `/tools/fund-dragon-recovery/` | 基金净值、持仓 | P0 已改当晚 22:30 + 次晨 08:15 补；待线上验证 |
| 光通信跌幅榜 | `/tools/optical-decline-board/` | 光通信个股行情 | 收盘版 11-30；盘中另有实时阶段 |

> 指数波浪跟踪 `/waves` 已于 2026-12-01 下线，不再计入时效分组；`wave-tracker-daily.yml` 与 `stock-wave-daily.yml` 已删除，源码和历史快照仅保留本地研究。
>
> 2026-12-18 起主动暂停自动更新（改为手动，页面标记「主动暂停」，用 `assets/data-status.js` 的 `data-status-paused` 标记）：趋势买卖点、周期镜像、产业温度计、光通信周期、光模块双龙。对应 workflow 只保留 `workflow_dispatch`，watchdog 巡检清单同步剔除；恢复时把对应 schedule/补跑分支加回即可。主升浪发现器不受影响，拆到 `main-wave-daily.yml` 继续自动更新（`update.py --main-wave-only` 先刷新沪深300基准再算快照）。
>
> 2026-12-18 部署存储治理：Hobby 的 Deployment Storage 10GB 上限被默认 30 天保留期放大。两个主力项目（code-all、myapp-note）的部署保留期已改为 1 天；`apps/notes/vercel.json` 增加 `ignoreCommand`，只有 `apps/notes` 有改动时笔记站才构建。行情数据提交只触发 code-all 部署（约 95MB/次），不再触发笔记站约 1.1GB/次的 Next.js 部署。
>
> 2026-12-18 第二轮存储优化（不改数据源/结果）：`tools/optical-decline-board/archive` 加入 `.vercelignore`（旧归档不再随线上发布，git 仍保留）；`main-wave-daily` 只留 15:35 / 16:35 两窗，`investment-valuation` 只留 22:05，`top-radar-daily` 只留 16:10，`etf-market-flow` 只留 10:10，延迟或漏跑由 watchdog 发现落后后补跑；`market-trackers` 的 `etf-close` 只走 19:33 / 21:13 / 23:47 三个固定晚间窗口 + 凌晨 00:00–02:00 补跑，不再由其他 catch-up / 事件顺带触发；`scripts/market-cloud-update.py` 在盘后初值相对已发布快照仅有 `build_id` / `built_at` / `generated_at` / `fetched_at` 变化时跳过写文件和提交。

### 3.2 次日 08:30（5 个）

| 页面 | 路径 | 主要数据 | 现状（2026-12-01） |
| --- | --- | --- | --- |
| 逃顶雷达 | `/taoding` | 全市场收盘、模型 | 业务日 11-30，12-01 05:21 更新 |
| 周期镜像 | `/mirror` | 全市场构建 | 11-30，12-01 04:17 构建 |
| 国家队 ETF | `/tools/national-team-etf/` | ETF 份额、指数 | 11-30，12-01 10:48 构建，次晨复核 |
| 产业温度计 | `/industry-heat` | 行业多源数据 | 行情 11-30，12-01 06:24 更新 |
| 光通信周期 | `/tools/optical-cycle/` | 行情 + 披露 | `asOf=12-01`，行情 11-30，披露 11-29 |

国家队当前 10:48，是次日组里唯一没达到 08:30 的页面；P2 决定提前抓取，或把承诺改成 11:00。

国家队 ETF 多口径追踪与正式份额共用次晨 10:40 检查，回执中的持仓业务日必须与份额业务日一致。交易日 14:16 / 14:36 的盘中留档以此前 20 日全天成交量中位数为基准，记录 1.8 倍主参考及 1.5、2.0 倍对照的达标情况，不推算盘中份额。19:33 / 21:13 的盘后任务在份额齐全时单列三档留存、同步留存、净增与指数结构试算。次晨复核要求三档同日、逐日数据对齐、分指数金额与合计一致。正式页面只接收复核通过的同版本数据。盘中由个人服务器主采，market-trackers 工作流兜底。正式区跳过同日重算前核对模型版本、配置摘要和三档结构，盘后检查与当前配置一致。盘中留档写入 cloud-state/intraday-latest.json，次晨并入正式快照。巡检在补采前核对云端当日留档，旧模型、缺档或跨日结果不能当作已完成。独立服务器仅下载巡检脚本，因此其模型常量由测试对照 config/position.json。

国家队 ETF 1.3 增加北京时间 23:47 补采深市份额，跨零点至 04:00 前的盘后任务只核对前一自然日，00:00–02:00 的既有兜底也会补查。晚间 15 只齐全且三档、分时和账本同版同日即跳过。模拟账本以分指数留存变动、当日均价和收盘价计算剩余成本、浮动与已实现损益。分时留档要求上一正式日基准、当天完整五分钟段和 15 只行情齐全。第二个时间段更新留档，网页从 data/intraday/pulse5.json 读取带时点的摘要。盘后和正式批次按新浪五分钟整日 48 段与项目日线勾稽。前 10 日同段至少 8 日有效，5 倍且超额 5 亿元才标记。含脉冲试算只补日线窗口外该产品当日带符号的交易所份额变化，按指数重算留存上限。分时缺口不填零，保留原三档日线，巡检按 pulse5_date 补采。历史分时汇总随正式快照继承，原始成交保留在批次及 14 天审计附件。

国家队 ETF 承接效率 v1.0 随持仓更新。沪深交易所历史份额计算至 2026-11-02，此后按逐日正式净申赎续算，五指数行情及 15 只基金必须齐全。盘中只校验最近正式版本，盘后齐全才发布试算，次晨正式版、网页和巡检同时检查业务日和三档。分母不足 100 亿元留空，承接信号不进入持仓留存。

国家队 ETF 另有盘中留档和盘后初值。盘中补采窗口为交易日 14:15–14:45，收盘后保留历史值，等下一交易日再采。盘后初值从 20:00 起检查。交易所正式份额从对应交易日的下一自然日 10:40 起检查，周六上午覆盖周五。全市场 ETF 份额背景从次日 10:42 起检查，沪深两融余额从下一工作日 11:20 起检查。板块轮动前瞻对照按当日 17:15 检查。

资金面收盘版可以在龙虎榜发布前生成。工作日晚间 20:00 后，巡检再核对收盘版里的龙虎榜日期，缺当日披露时补跑原收盘工作流。龙虎榜迟发只记录在巡检报告。两融仍按次日披露口径核对。

### 3.3 实时（1 个）

- **量能观察台** `/tools/volume-lab/`：`/api/volume` 现算，`tradeDate=12-01`。
- 页内实时阶段不单独占分组：pulse 午盘、跌幅榜盘中。

### 3.4 待定（1 个）

- **333 投资理论** `/tools/investment-theory/`：估值快照 11-30。估值源当晚发布则归当晚，否则归次日 08:30；定档后更新本节。

### 3.5 用户数据（2 个）

- **网格交易管理器** `/tools/grid-trading-manager/`：用户账本，私有 Blob 同步，不参与行情 SLA。
- **临时笔记本** `/notes`：Next.js + PostgreSQL，不参与行情 SLA。

### 逃顶雷达与逃命顶

交易日北京时间 16:10 计划运行 `top-radar-daily.yml`，17:10 起巡检分别检查 `summary.json` 和 `escape_shadow.json`。两份文件共用一次补跑，保留创业板指、科创 50 及全部板块的逃命顶监测。快照随 Git 部署，Blob 不可用时沿用仓库中的板块配置。

宽基变盘于 2026-12-27 下线。页面及 API 返回 410，Vercel Cron 已移除，工作流移至 `.github/archived/`，不再执行计算和微信发送。保留历史快照 `investment/index-turn/v1.json` 及[原运行说明](index-turn-alerts.md)。

## 4. 状态机与 SLA

| 状态 | 判定 | 页面文案 | 告警 |
| --- | --- | --- | --- |
| `current` | `asOf >= expected` | 已更新 · 数据日 {asOf} | 否 |
| `refreshing` | 已触发、锁存在、未超时 | 更新中，预计 {time} | 超过 15 分钟 |
| `source_pending` | 源未发布，且未到源承诺时间 | 源未发布，预计 {time} | 超过源承诺时间 30 分钟 |
| `failed` | 抓数、校验或写入失败 | 更新失败，显示 {asOf} | 立即 |

- 检查点：**23:00** 检查当晚组 7 个；**08:30** 检查次日组 5 个。
- 连续 2 个检查点未 `current` 才 Pushplus，避免单次抖动；`failed` 立即推送。
- 周末和节假日：`expected` 取最近交易日，不算失败。
- **「源未发布」是合法状态，不是故障**。例如 22:00 打开双龙，应显示「净值尚未发布，预计 22:30 后更新」，而不是红色报错。
- 当晚发布标「初值」，次日复核后标「终值」；净值、估值可能修订，不能混用。

## 5. 刷新契约

每个数据集实现同一套幂等刷新：

```text
expected = previousWorkday(completedThrough(now))   // 交易日历
existing = store.read(path)
if existing?.asOf >= expected:
    return { status: 'current', asOf: existing.asOf }

snapshot = load()
validate(snapshot)                                  // asOf、行数、覆盖率、来源
if existing?.asOf >= snapshot.asOf:
    return { status: 'unchanged', asOf: existing.asOf }

store.write(path, snapshot, existing?.etag)         // ETag 条件写
return { status: 'published', asOf: snapshot.asOf }
```

参考实现：`lib/sectorRotation.js` 的 `refreshStoredSnapshot()`。

约定：

- **幂等**：重复调用返回 `current` / `unchanged`，不重复计算、不重复写。
- **冲突**：`store.isConflict(error)` 时重读重试，最多 3 次。
- **锁**：`investment/locks/{job}.json`，TTL 10 分钟；同一 job 同时只允许一个 refresh。
- **读时补刷**：GET 发现 `asOf < expected` 且无锁，后台触发刷新；先返回旧快照并带 `refreshing: true`，页面 30–60 秒轮询。
- **存储**：快照 `investment/{job}/v1.json`；状态 `investment/status/{job}.json`；历史可选 `investment/{job}/history/{asOf}.json`。
- **禁止**用 `new Date()` 直接当数据日；必须走交易日历。
- **禁止**把半成品写进 `latest`；先写 `{asOf}.json`，校验通过后再切指针。

### 触发矩阵

| 触发器 | 角色 | 建议时点 | 失败影响 |
| --- | --- | --- | --- |
| Market watchdog | 兜底巡检 + 告警 | 每小时 :05；23:17、08:35 检查点 | 无，读时补刷兜底 |
| Vercel Cron | 预热 | 22:00、22:30；08:00 | 无，读时补刷兜底 |
| GitHub schedule | 主触发（不可靠） | 保留现有 cron | 无，允许延迟 |
| 页面读时 | 最终兜底 | 请求触发 + 10 分钟锁 | 用户看到 `refreshing` |

Vercel Cron 条数受套餐限制；不够时由 GitHub schedule 或外部 cron 调用 `workflow_dispatch` 代替，不把准点当成正确性依赖。

### Market watchdog（2026-12-03 落地）

`scripts/market-watchdog.mjs` + `.github/workflows/market-watchdog.yml`，解决“任务整天没跑却没人知道”的问题。

- **判定只看已发布数据**：逐项读取线上数据日，与 `previousWorkday(completedThrough(now))` 比较；不重算行情，因此不会和数据 writer 抢写。
- **每小时一次**：GitHub schedule 实测曾延迟 9–18 小时。个人服务器在关键窗口追加检查，尤其是收盘后和 ETF 盘中窗口。
- **定点补跑**：落后任务用 `workflow_dispatch` 叫醒对应 workflow。每轮合并工作流及入参相同的请求。收盘和次日任务在 15:45–23:45、07:50–11:45 补跑。ETF 盘中留档与盘后初值分别受自己的时间窗约束。
- **区分合法等待**：双龙 22:30 前、ETF 正式值 T+1 上午、333 估值次日 08:20 前仍未发布时标为 `pending_source`。估值到期后可补跑，光通信周期披露只记录，两项均不计入时效告警。
- **每日任务（美股 QDII 额度）**：`/tools/qdii-quota/data/latest.json` 的 `meta.date` 按当天（北京时间，含周末）到期，可期待时刻 10:30；08:35 巡检只记 `pending_source`，10:42 / 11:35 仍缺当天快照即判 `stale` 并叫醒 `qdii-quota-daily.yml`。`meta.status=partial`（部分份额抓取失败、沿用上一版）按 `failed` 处理并叫醒重试。
- **告警**：23:17、08:35 两个检查点汇总 Pushplus；其余时段只写日志。巡检本身不向仓库提交文件（避免巡检触发整站部署），报告留在 Actions 产物 `market-watchdog-log`，结论同时写进运行页摘要。
- **依赖**：仓库 Actions secret `PUSHPLUS_TOKEN`（2026-12-03 从 Vercel 生产环境同步补齐）。此前仓库只有 `MONITOR_SECRET`，所有 Actions 侧 Pushplus 实际上是空跑——这也是“失败了没人知道”的直接原因。缺 token 时巡检会在运行页给出 `::warning`，不再静默。
- **大快照只读头部**：跌幅榜 JSON 约 3.5MB，用 `Range` 读前 8KB 取 `data_date`，2 秒内完成；Range 不可用时回退全量。

### ETF 盘中采集

2026-12-27 起，个人服务器的 `CodeAll-ETF-Intraday` 在周一至周五北京时间 14:10 启动 WSL 预热。14:16、14:36 各采一轮，目标分别为 14:15、14:35 端点。第一轮失败于 14:21、14:27 重试，第二轮失败于 14:41、14:47、14:52 重试。进程中断后由 Windows 多个触发点重新拉起。任务使用 k3 的 S4U 身份和 Ubuntu-22.04 下的 codeall-etf，窗口隐藏，任务不可并发。GitHub 14:19、14:39 兜底，另保留原巡检和半小时补跑。

两端均读取 main 的完整留档。满足本轮要求时跳过，未齐时保留已有快照。若同时发布，按最新 main 核实是否已有同一轮完整结果，禁止强推。五分钟信号在 `data/intraday/pulse5.json`，完整记录在 `cloud-state/intraday-latest.json`，次晨正式复核才同步完整公开快照。只在连续竞价窗口采集，休市不生成盘中数据。

Windows 任务脚本为 `C:\ProgramData\CodeAllMarketTasks\run-server-etf-intraday.ps1`，用 `-Install` 安装，`-Mode check` 只读预检。WSL 脚本由 `scripts/server-etf-intraday.sh` 安装到 `/usr/local/lib/codeall-etf/etf-intraday.sh`（0755）。Windows 日志见 `%LOCALAPPDATA%\CodeAllMarketTasks\etf-intraday-YYYY-MM-DD.log`。原始行情和快照按日期、时间保存在 WSL 的 `/var/lib/codeall-etf/intraday/archive/`。禁用该计划任务即可暂停服务器主采，保留 GitHub 兜底。

### 全市场 ETF 申赎背景（2026-12-31）

周一至周六北京时间 10:10，服务器任务 `CodeAll-ETF-MarketFlow` 向当时的 main 提交推送当日唯一标签 `codeall-etf-flow-YYYYMMDD`。GitHub 的 `etf-market-flow.yml` 读取最新 main 并采集上一交易日数据。保留 GitHub 10:10、11:35 定时任务，所有入口共用并发组与日期检查，已发布则跳过计算和提交。

服务器原有巡检在 10:42、11:35 检查发布数据。每个检查点允许重试前一时段的失败，同一时段的失败仍受两小时冷却限制。运行中、排队中、main 已更新等待部署均不重复触发。

将 `scripts/server-etf-market-flow.sh` 安装至 Ubuntu-22.04 的 `/usr/local/lib/codeall-etf/etf-market-flow.sh`（0755），将 `scripts/run-server-etf-market-flow.ps1` 放到 Windows 的 `C:\ProgramData\CodeAllMarketTasks`，用 k3 执行 `-Install` 注册隐藏的 S4U 任务。`-Mode check` 只核对 main 上的标签触发配置。日志在 `%LOCALAPPDATA%\CodeAllMarketTasks\etf-market-flow-YYYY-MM-DD.log`。

### 个人服务器补触发

Windows 计划任务 `CodeAll-Market-Watchdog` 复用 ETF 兜底的 Ubuntu-22.04、`codeall-etf` 用户、Node 和仓库部署密钥。工作日北京时间 14:20、14:37、17:30、21:15、22:45、23:25 扫描，周一至周六 08:35、10:42、11:35 扫描。

服务器先读取公开快照。发现已到期且可补的任务时，给本轮扫描使用的 `main` 提交打 `codeall-watchdog-refill-*` 标签，让 GitHub 立即启动同一套巡检。标签保留触发记录。扫描和标签均不改动 `main`，行情仍由原工作流计算和发布。任务沿用 `k3` 的登录身份访问该用户的 WSL，服务器重启后需要该用户登录。原 `CodeAll-ETF-FinalFallback` 继续独立核对交易所正式份额。

资金面和笔记 CI 的路径触发限定在 Git 分支，避免 GitHub 在标签事件上跳过路径过滤时连带启动这些任务。

- 安装文件从仓库的 `scripts/run-server-market-watchdog.ps1` 和 `scripts/server-market-watchdog.sh` 发布。Windows 放入 `C:\ProgramData\CodeAllMarketTasks`，WSL 放入 `/usr/local/lib/codeall-etf/market-watchdog.sh`，随后用 `k3` 执行 PowerShell 脚本的 `-Install`。
- 检查模式 `-Mode check` 只读线上快照。验证模式 `-Mode verify` 以 `codeall-watchdog-verify-*` 标签启动一次只读 Actions 巡检，确认服务器到 GitHub 的触发链路。
- Windows 日志在 `%LOCALAPPDATA%\CodeAllMarketTasks\watchdog-YYYY-MM-DD.log`，最新巡检报告在 WSL 的 `/var/lib/codeall-etf/market-watchdog/market-watchdog-report.json`。Actions 产物仍保留七天。暂停服务器补触发可禁用 `CodeAll-Market-Watchdog`。

## 6. 数据字典

| 数据 | 来源 | 通常可得 | 消费页面 | 刷新方式 |
| --- | --- | --- | --- | --- |
| 指数/个股/ETF 日线 | 东财、腾讯 | 15:30 后 | 逃顶、趋势、主升浪、跌幅榜、镜像 | Node / Python |
| 板块/行业行情与资金 | 东财 | 15:30–16:30 | 板块轮动、pulse、产业温度 | Node |
| 指数估值 PE/PB | Index Hub / 中证 | 收盘后–次日晨 | 333 | Node |
| 基金净值 | 基金公司、东财 | 通常 20:00–23:00 | 双龙 | Python / Node |
| ETF 份额 | 交易所、基金 | T+1 早 | 国家队 | Python |
| 公告/披露 | 交易所 | 16:00–24:00 | 光通信周期 | Python |
| 盘中行情 | 腾讯、东财 | 实时 | 量能、回撤、pulse 午盘、跌幅榜盘中 | API 现算 |

备注：

- 东财在海外 runner 访问不稳；主升浪、板块轮动必须有腾讯等备用源。
- 基金净值是事件驱动，不用固定 cron 判定失败；22:30 未出是 `source_pending`。
- 数据源修订时，保留旧快照并在状态里记录 `revision`，页面不得静默覆盖历史。

## 7. 迁移清单

### P0（本周）

- [x] 新增本文，并更新 `AGENTS.md`、`README.md`、`docs/market-tracker-updates.md`。
- [x] 主升浪：加腾讯备用源（前复权优先，缺失或 501 时回退不复权）；`update_main_wave` 失败不再吞，写 `main-wave-status.json` 并让 workflow 变红；加 `expected` 闸门。
- [x] 双龙：cron 08:43/11:19 改为 22:30（`30 14 * * 1-5`）+ 次日 08:15（`15 0 * * 1-6`）；fund 补跑窗口改为 22:10–08:59；22:30 未出标 `source_pending`，次日 08:15 再补。
- [ ] 全站行情 badge：主升浪、双龙两页样板已接 `assets/data-status.js`；其余 14 个行情页待接。网格、笔记不参与。

#### P0 落地记录（2026-12-01）

| 文件 | 改动 |
| --- | --- |
| `tools/trend-signals/main_wave_v2.py` | `refresh` 增加 `fallback_fetch`；抽出 `_normalize_rows`；快照记录 `data_sources` |
| `tools/trend-signals/update.py` | 新增 `fetch_tx_kline`（腾讯 qfq → 不复权，成交额按 volume×close 估算）；`update_main_wave` 加 `expected` 闸门与状态写入；失败不再吞 |
| `.github/workflows/trend-signals-daily.yml` | 数据提交后检查 `main-wave-status.json`，非 `current` 让 job 变红 |
| `scripts/market-cloud-update.py` | fund `cutoff` 改为当天；捕获 `update.py` 输出；`source_pending`/`failed` 写 `status.json`；`publish` 支持 status-only |
| `.github/workflows/market-trackers.yml` | fund cron 22:30 + 08:15；catch-up 22:10–08:59 |
| `assets/data-status.js` | 共享四态 badge；主升浪页用 `data-status-url` 接入，双龙页由脚本自动挂载 |
| `tools/trend-signals/main-wave.html` | 接入 badge |
| `assets/site-theme.js` | 双龙页按路径懒加载 `data-status.js`，不改动受发布哈希约束的 `v3_report.py` |

#### 2026-12-04 观测与修复

收盘后手动补跑 8 个任务时暴露两个会长期阻断日常更新的问题，均已修：

| 任务 | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 产业温度计 | 连续失败，`FAILED <symbol> stock_zh_a_daily 已在 1.20.46 更名` | `requirements.txt` 只写 `akshare>=1.16,<2`，runner 装到 1.20.46+，东财兜底路径调用的旧接口已移除 | 锁 `akshare<1.20.46` |
| 逃顶雷达 | 跑数成功但 `Commit data` 报 `! [rejected] main -> main (fetch first)` | 与 pulse / ETF / mirror 并发推送，直接 `git push` 无重试 | 改为 `git pull --rebase` 后重试 3 次，与 industry-heat 一致 |

同日观察：`push2his.eastmoney.com`（东财历史 K 线）在本机不可达，本地无法复现线上抓数；行情类任务只能走 Actions 验证。

晚间复核发现，创业板指和科创 50 已到 12-04，四个行业仍为 12-03。腾讯股票日线接口的截止日为排他边界，半导体样本截止传 12-04 时最后一条为 12-03，截止传 12-05 时拿到 12-04。逃顶雷达取数把请求截止移到业务日次日，本地只保留业务日及以前的行情。发布前校验两个固定指数与全部行业是否覆盖同一已确认交易日，巡检也按其中最早的数据日判断。

验证记录：

- 东财全失败、仅腾讯不复权的条件下，主升浪 62 个代码全部取到，17 只 ETF 覆盖 1.0，快照数据日 11-30。
- `expected` 闸门：快照 11-27、指数 11-30 时写 `failed` 并抛错；快照 11-30 时写 `current`。
- 双龙分支：`同日净值覆盖不足` → `source_pending` 并保留旧快照；其他错误 → `failed` 并抛错；成功 → `current`。
- 尚未验证：真实 GitHub Actions 跑一次、Vercel 部署后的 badge 读取、22:30 当晚基金净值是否齐全。

### P1（1 周）

- [x] 巡检与补跑：`scripts/market-watchdog.mjs` 每小时比对 12 个任务的已发布数据日，落后即 `workflow_dispatch` 叫醒，23:17/08:35 汇总 Pushplus（见 §5 Market watchdog）。
- [ ] 趋势、跌幅榜、主升浪迁 Node 现算 + Blob；Vercel Cron 预热。
- [ ] 板块轮动：GET 加读时补刷，复用现有 `refreshStoredSnapshot`。
- [ ] pulse 收盘：保持 20:45 前发布，补 `status.json`；history 跟随。

### P2（2 周）

- [ ] 逃顶、镜像：GET 落后时触发 `workflow_dispatch`；schedule 兜底；失败变红。
- [ ] 国家队：08:30 前出，或把承诺改成 11:00。
- [ ] 333：按估值源定档；当晚出则当晚，否则次日 08:30。
- [ ] 光通信周期：披露齐后再发，页面标「披露截至」。

### 验收标准

- 连续 5 个交易日，23:00/08:30 检查点的 `current` 率 ≥ 95%。
- 任一 `failed` 在 5 分钟内 Pushplus。
- 页面 badge 与实际 `asOf` 一致，不出现「文案说已更新、数据还是旧的」。
- 无静默失败：workflow 变红 + `status=failed`。
- P1 完成后，日常数据更新不再触发整站部署。

## 8. 失败排查

1. 看页面 badge：`source_pending` 等源；`refreshing` 超过 15 分钟查锁；`failed` 看 `status.error`。
2. 看 GitHub Actions run 和 Vercel Function logs；Actions 日志无 token 时用仓库网页。
3. 手动补跑：`workflow_dispatch`（推荐），或在 Actions 里跑一次 Market watchdog 并勾选 `force`；`POST /api/jobs?job=...` 仍是目标态，尚未实现。
4. 巡检报告：Actions 产物 `market-watchdog-log`（保留 7 天），每行给出 `asOf`、`expected`、判定和动作。
5. 源不可用：切备用源；仍失败保留上一版，不发布半成品。
6. 页面仍旧：确认 Vercel deployment `Ready`；确认数据写的是 Blob 而不是仓库 JSON。
7. GitHub 提交已生成但 Vercel 检查报 `Deployment rate limited` 时，在线站点继续使用上一个 Ready 版本。巡检看到 `main` 已有达标的静态快照时记录 `awaiting-deployment`，避免重复叫醒采集。限额恢复后用最新 `main` 生成一次生产部署，再核对公网。资金面在交易窗口外的预期跳过只写 Actions 日志，避免状态时间戳反复触发构建。

## 9. 边界与风险

- **函数额度**：项目代码注释注明 Hobby 12 个 Serverless Function 上限；新增任务走 `api/jobs.js` router，不要一个任务一个函数。
- **计算时长**：全市场扫描（逃顶、周期镜像）留在 GitHub Actions；Serverless 只做轻量日线计算。
- **GitHub 延迟**：实测 9–18 小时，只当兜底，不当正确性依赖。
- **数据源**：东财海外访问不稳，主升浪/板块轮动必须有备用源。
- **数据修订**：当晚标「初值」，次日标「终值」；净值、估值可能变。
- **触发滥用**：读时触发加锁 + 全局限流；`workflow_dispatch` token 只放 Vercel 环境变量。
- **文档时效**：本文的「现状」列是 2026-12-01 观测值；迁移后更新，不要当永久事实。

## 10. 相关文档

- [现有云端调度](market-tracker-updates.md)：GitHub Actions 的时刻表（现状）。
- [项目规则](../AGENTS.md)：提交、测试、密钥与部署约定。
- [工具站 UI 规范](ui-design.md)：页面状态与视觉规范。

## 双创 ETF 策略

独立页面 /dual-etf，控制台 /dual-etf/admin。按收盘和次日开盘两个事件更新。收盘日线双向核对后才准备下一交易日计划，开盘报价交叉一致后登记模拟成交。日常写入私有 Blob strategies/dual-etf/v1/state.json。GitHub Actions 独立检查和补跑，页面显示最近确认交易日、开盘数据日和刷新状态。详见 [策略维护手册](../apps/dual-etf/README.md)。
## 美股 QDII 额度监测

独立功能页 `/qdii` → `tools/qdii-quota/index.html`，数据在同一目录 `data/latest.json`、`events.json`、`history.json`，由 `tools/qdii-quota/update.py` 生成，监测池 `config/pool.json`（76 个人民币份额 / 27 个系列 / 6 个美股指数：纳指100、标普500、纳指科技、标普500信息科技、标普500等权、标普100等权）。只收被动指数与指数 FOF，剔除主动 QDII、美元份额、场内 ETF。

- 数据源：天天基金各份额基金页「交易状态」（申购状态 + 单日累计购买上限 + 是否代销）+ 基金销售公告 `JJGG type=5`（过滤节假日/销售机构/费率等噪声）。
- 调度：`.github/workflows/qdii-quota-daily.yml`，每天 UTC 00:15 / 08:15 / 12:15（北京 08:15 / 16:15 / 20:15）+ `push`（仅 `tools/qdii-quota/**` 与工作流自身）+ `workflow_dispatch`。
- 幂等与失败：与上一版快照逐份额比对，事件按 id 去重；同一天重跑覆盖当日历史；单只失败沿用上一版并写 `status=partial`，失败超过 4 只整轮中止不写文件并让 workflow 变红。
- 口径：变化分「重大 / 一般 / 线索」；重大 = 恢复申购、暂停申购、取消限购、新增限购、上调 ≥10 倍或 ≥5 倍且新额 ≥100 元/日、下调至 ≤10% 或 ≤20% 且原额 ≥100 元/日。
- 新增份额：`python tools/qdii-quota/build_pool.py --check` 检查差异，`build_pool.py` 重建监测池。详见 [工具说明](../tools/qdii-quota/README.md)。该线沿用仓库 JSON 提交 + Vercel 自动部署模式（同逃顶/产业温度计）。

### 2027-01-02 通知调整

market-watchdog 只做巡检、补跑与上传报告，检查点保留。行业热度、光通信周期、指数趋势、双创 ETF 不发微信，投资目标仅保留模拟检查。午盘快照缺失后延迟 90 秒复查主分支。

主升浪沿用 main-wave-daily，初步转强、独立走强与放量确认在网页展示，当日启动预警合并发送。交易所休市日期由 tools/trend-signals/data/exchange-closures.json 共享，2027 年依据[上交所公告](https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20261224_10842072.shtml)。历史复盘使用 python tools/trend-signals/validate_wave.py 本地缓存目录 --download，日线缓存留在仓库外，固定截止 2026-12-31。备用源可用天数会随时间变化，复核时核对 main-wave-audit.json 的 inputs。

### 主升浪启动预警 v4

仅 main-wave-daily 推送。近 3 日涨超 4% 且领先沪深300 超 2 个百分点，跟踪池 3 日上涨过半、5 日上涨至少四分之三，继续执行过热与冷却过滤。线上要求当前跟踪池全部有效，缺基准或 ETF 时保留旧快照。按日期与代码去重，兼容同日 v3 的已发记录。研究池之外的 21 只 ETF 只做复核，不改变线上跟踪池。复盘命令增加 --extra 补充缓存目录，算法与生产共用 breadth_by_date 和 launch_indices。两个缓存目录均不入库。

### 主升浪相对强度筛选 v5

v4 启动条件和冷却保持不变。用截至当日的 250 个日超额收益和两段相对强度做二次筛选，降级项保存在 main-wave.json 的 screened 列表，不进入微信 history。振幅放大只加提示。历史复核用 python tools/trend-signals/validate_wave.py 原池缓存 --extra 补充池缓存 --check-pool 检验池缓存，参数依次对应 17、21、28 只。三组的同步上涨比例均由原池提供。使用冻结的 2026-12-31 数据，补充池与检验池为腾讯 800 根日线。统计逐段核对首次日期，单独展示推迟与漏掉的数量。
