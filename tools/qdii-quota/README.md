# 美股 QDII 额度监测（`/qdii`）

只盯「不漂移」的美股指数 QDII：每天自动检查场外人民币份额的**申购状态**与**单日累计购买上限**，记录放开、收紧、暂停与恢复。

- 线上页面：`https://1.688680.xyz/qdii`
- 页面文件：`index.html` / `style.css` / `app.js`
- 数据目录：`data/latest.json`（页面直读）、`data/events.json`（全部变化事件）、`data/history.json`（逐日压缩快照）
- 监测池：`config/pool.json`（76 份额 / 27 系列 / 6 指数）

## 监测范围（不漂移）

只纳入持仓被指数锁定的美股 QDII 人民币份额：

- 指数：纳斯达克100、标普500、纳斯达克科技、标普500信息科技、标普500等权重、标普100等权重
- 类型：`指数型-海外股票` 与 `QDII-FOF`（天弘标普500 通过标普500指数基金/ETF 跟踪）
- 排除：主动管理 QDII（如景顺长城全球半导体芯片 501225，跟踪标的「无」，可漂移）、美元现汇/现钞/美汇份额、场内 ETF
- 份额：保留 A/C/E/F/D/I/T 等全部人民币份额；其中天天基金暂不代销的份额标「非代销」，页面默认只显示在售份额，可取消勾选查看全部

## 数据口径

- **交易状态**：`https://fund.eastmoney.com/{code}.html` 的 `buyWayStatic` 区块，解析为 `open / limited / suspended / closed / unknown`，并提取 `单日累计购买上限`（元）与赎回状态、是否代销（`该基金暂不开放购买`）。
- **变化判定**（与上一版 `latest.json` 逐份额比对）：

| 类型 | 判定 | 级别 |
| --- | --- | --- |
| 恢复申购 | 暂停/封闭 → 开放/限大额 | 重大 |
| 暂停申购 | 开放/限大额 → 暂停/封闭 | 重大 |
| 取消限购 | 限大额 → 开放申购 | 重大 |
| 新增限购 | 开放申购 → 限大额 | 重大 |
| 放宽额度 | 限大额金额上调 ≥10 倍，或 ≥5 倍且新额 ≥100 元/日 | 重大；其余一般 |
| 收紧额度 | 限大额金额下调至 ≤10%，或 ≤20% 且原额 ≥100 元/日 | 重大；其余一般 |
| 披露/未披露额度、首次披露、状态暂缺、暂停↔封闭 | 仅作线索 | info（不计入变化统计） |

- **公告**：`https://api.fund.eastmoney.com/f10/JJGG?fundcode={code}&pageIndex=1&pageSize=50&type=5`（基金销售公告），保留标题含「申购 / 大额」的条目，剔除节假日休市、销售机构、费率、直销、美元份额等噪声；每个系列保留最近 8 条。
- **失败策略**：单只抓取失败沿用上一版快照并标 `stale`、`meta.status=partial`；失败超过 4 只整轮中止不写文件（保留线上上一版），进程退出码 1 让 workflow 变红。`limit` 只对 `limited` 有意义，`暂停申购` 页面上的历史限额不参与比较。

## 文件

| 文件 | 作用 |
| --- | --- |
| `build_pool.py` | 抓取天天基金全量列表与基本概况，重建 `config/pool.json`；`--check` 只检查是否出现新增/消失份额 |
| `update.py` | 抓取 76 只份额状态 + 27 个系列公告 → 变化检测 → 写 `data/*.json` |
| `tests/test_update.py` | 状态解析、变化分级、公告过滤单测 + 模拟两日运行（幂等、失败阈值） |
| `index.html` `style.css` `app.js` | 独立功能页（复用 `/assets/workspace-theme.css` 与 `/assets/site-theme.js`，无外部依赖） |
| `.github/workflows/qdii-quota-daily.yml` | 每天北京 08:15 / 16:15 / 20:15 自动检查并白名单提交数据 |

## 日常操作

```bash
# 手动跑一次（采集 + 对比 + 写数据）
python tools/qdii-quota/update.py

# 只跳过公告抓取（调试）
python tools/qdii-quota/update.py --no-announcements

# 测试
python -m unittest discover -s tools/qdii-quota/tests -v

# 检查是否有新上市份额没进池（有输出时按提示补充 FAMILIES/重建）
python tools/qdii-quota/build_pool.py --check
python tools/qdii-quota/build_pool.py   # 重建 pool.json（约 10 秒）
```

## 注意

- 停牌/节假日休市公告、销售机构暂停业务等不代表额度变化，已被公告过滤词排除；如遇新的公告模板导致噪声，补充 `update.py` 中 `ANNOUNCE_EXCLUDE`。
- 页面与数据都在 `main` 分支，数据由 `qdii-quota-daily` 工作流提交后 Vercel 自动部署；提交时只 add `tools/qdii-quota/data/*.json`。
- **副侧兜底**：个人服务器的 `CodeAll-Market-Watchdog`（`scripts/market-watchdog.mjs`，个人电脑上的计划任务）已纳入「美股QDII额度」巡检——北京时间每天 10:30 后若线上 `meta.date` 仍不是当天，或 `meta.status=partial`（部分份额抓取失败），服务器会打 `codeall-watchdog-refill-*` 标签唤醒 GitHub 侧巡检，再由其 `workflow_dispatch` 叫醒 `qdii-quota-daily.yml` 重跑。工作流本身另有 `push`（仅 `tools/qdii-quota/**` 变更）触发。
- 页面通过短链 `/qdii` 访问，页面内 CSS / JS / 数据必须使用 `/tools/qdii-quota/...` 绝对路径（`app.js` 的数据目录从脚本自身 `src` 派生），否则短链下相对路径会解析到站点根导致 404；`tests/test_site_paths.py` 会拦截这类回归。
- `history.json` 保留最近 730 天；`events.json` 为全量追加，事件 id 由日期+份额+前后状态组成，重跑幂等。
- 第三方（天天基金）展示可能有延迟或缺口，额度以基金公司公告为准；本页不构成投资建议。
