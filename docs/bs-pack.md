# 14070 省考速记包（/bs）

面向四川省高等教育自学考试 14070 企业运营管理（成都文理学院 · 273 次省考）的**精简速记页**：从网考平台模拟练习题库 87 题中，挑出 42 单选 + 11 判断 + 19 道「答案不到 60 字、好背」的主观题，共 **72 题**，做成可交互的独立单页；一览默认只展开这 72 题，也可一键切到「全量」查看全部 87 题（含 34 道主观题）。

## 访问

- 线上地址：<https://1.688680.xyz/bs>
- 公开、无密码、无登录；只引用同源静态资源，遵守 `/bs` 的严格 CSP（禁止内联脚本 / 样式）。
- `vercel.json` 两条规则（紧跟 `/sk` 规则之后）：
  - `^/(?:bs(?:/.*)?|tools/bs/.*)$`：附加 CSP、`Cache-Control: private, no-store`、`X-Robots-Tag: noindex`；
  - `^/bs(?:/index\.html)?/?$`（host `1.688680.xyz`）→ `/tools/bs/index.html`。
- 页面**不加入** `assets/site-defaults.js` 的入口列表（与 `/sk` 一致，不放进首页导航）。

## 文件结构

| 文件 | 作用 |
| --- | --- |
| `tools/bs/index.html` | 页面骨架：共享主题 `/assets/site-theme.js` + `/assets/workspace-theme.css`，本页 `bs.css?v=3`、`data.js?v=2`、`bs.js?v=3`；含 `#bs-toast` 复制提示容器 |
| `tools/bs/bs.css` | 页面样式（继承明暗主题变量，圆角卡片 / 选项状态 / 题卡 / 答题区 / 一览通读排版 / 一览模式切换 / 复制按钮与 toast） |
| `tools/bs/bs.js` | 原生 JS 单页：hash 路由、客观题判分、主观题翻卡自评、PDF 式一览通读（字数少 / 全量切换）、点击复制答案、题卡、错题本、localStorage、键盘快捷键 |
| `tools/bs/data.js` | `window.BS_DATA`：速记版 72 题（`choice` 42、`judge` 11、`subjective` 19）+ `subjectiveFull` 34 道全量主观题 + `meta`（来源、`counts`、`countsFull`、剔除清单） |
| `tests/bsPack.test.js` | 路由 / CSP / 数据完整性 / 筛选口径 / 交互钩子回归测试 |

数据构建脚本：`D:\code_xuexi\tmp\bs_pack\build_bs_data.py`（读取 `D:\code_xuexi\sources\14070_网考平台模拟练习\` 的两份 JSON，输出 `bs_data.json` 与 `tools/bs/data.js`）。
PDF 构建脚本：`D:\code_xuexi\tmp\bs_pack\build_pdf.py` → `D:\code_xuexi\output\14070_省考速记包\14070_企业运营管理_省考速记包_72题.pdf`（A4）。

## 题目口径（2026-12-25）

- 来源：网考平台微信小程序（成都文理学院）→ 模拟练习 → 273 次高等教育自学考试省考 → 14070 企业运营管理 的「题目解析 · 参考答案」。模拟练习为随机组卷（每次 40 题），此前已连续取卷 100 次取全 87 题（其中主观题 34 道）。答案属**平台口径参考答案**，不得写成省教育考试院官方答案。
- 速记版收录（72 题）：
  - 单选 42（原题库 itemType 1 全部，4 选项，答案 A–D 分布 7/11/15/9）；
  - 判断 11（原题库 itemType 3 全部，正确 6、错误 5）；
  - 主观 19（答案全部 **< 60 字**）：填空 11 全部（答案 3–7 字）；名词解释 6（名解-01 价值 9 字、02 六西格玛DMAIC 42 字、04 VMI 36 字、09 瓶颈工序 42 字、10 TOC 28 字、11 顾客容忍区 36 字）；简答 2（简答-06 JIT 特点 22 字、简答-09 成本控制措施 35 字）。
- 精简版剔除 15 道（**不进 PDF、不进速记版翻卡与默认「一览」**，但在一览「全量」模式里保留）：名解-03 朱兰三部曲（67 字）、名解-05 服务补救（60 字）、名解-06 流程型生产（62 字）、名解-07 间歇式生产（84 字）、名解-08 OEE（75 字）、简答-01/02/03/04/05/07/08（140–363 字）、论述 01/02/03（242–820 字）。`meta.selection.dropped` 保留题号、标题与字数用于说明。
- 全量主观题（`subjectiveFull`，34 道 = 填空 11 + 名解 11 + 简答 9 + 论述 3）：含被剔除题目的题目与参考答案，仅供一览「全量」模式通读与复制。
- 填空题未改原文（含 `（　　）` 空位）；名解-11 原文的半角逗号按中文标点规范改为全角（未改文字）。

## 交互设计（网页独占）

- 顶部 6 个 hash 路由：`#/home` 首页、`#/choice` 单选、`#/judge` 判断、`#/subjective` 主观、`#/overview` 一览（PDF 式通读）、`#/wrong` 错题本；另有 `#/mix` 随机抽考 20 题（从 53 道客观题随机抽，可「换一组」）。
- 一览（`#/overview`）：
  - 默认「**字数少 · 好背**」：72 题按「一、单选 → 二、判断 → 三、填空 → 四、名解 → 五、简答 → 六、答案速查表」连续排开；**答案直接标出**（单选正确项标绿+字母徽标、判断给「答案 正确/错误」、主观题答案放在黄框里）。顶部 6 个目录 chips 可跳段；每节右上「↑ 回目录」；文末答案速查表（单选 42 格 7 列、判断 11 格 6 列，移动端 6/4 列）点题号可 `scrollIntoView` 跳回原题并高亮（`.is-flash`，1.7s），不改 hash、不写 localStorage；底部「↑ 回到顶部」。
  - 顶部右侧「**全量**」切换：87 题（42 单选 + 11 判断 + 填空 11 + 名解 11 + 简答 9 + 论述 3），多出「六、论述题」小节与「论述 3」目录 chips，速查表顺延为「七、答案速查表」。切换只改内存状态 `S.overviewFull`，不写 localStorage、不改 hash；切到全量时若已向下滚动会回到顶部。
- **点击复制答案**（2026-12-25 新增）：一览里每个主观题黄框答案（含全量里的论述题）、单选答案字母徽标、判断答案徽标，以及主观题翻卡的参考答案框，都可点击 / 触屏点按直接写入剪贴板：
  - 优先 `navigator.clipboard.writeText`，被拒或无 API 时回退 `document.execCommand('copy')`（临时 textarea `.bs-copy-helper`，不内联样式）；
  - 复制成功：按钮加 `.is-copied` 1.6s，黄框右侧/主观题答案框右上角的 `.bs-copytag` 文案由「⧉ 复制」变「已复制 ✓」，底部 toast（`#bs-toast`，`role="status"`）提示「已复制：答案前 30 字…」；失败则 toast「复制失败，请长按答案手动复制」；
  - 单选复制内容为「字母. 选项原文」，判断复制「正确 / 错误」，主观题复制完整参考答案（保留换行）。
- 客观题：点选项即判对错（正确答案绿色 ✓、错选红色 ✗、反馈条显示正确答案），点「下一题」翻页；题卡按 已答对 / 答错 / 未做 着色可跳转；「乱序」开关；答完自动记入 `localStorage`。
- 主观题：卡片式先默背后翻答案；填空可打字默写后「核对」（去标点空白比对，自动记「记住了 / 待巩固」）；看完答案自评「✓ 记住了 / 再背背」；可按 填空 / 名词解释 / 简答 筛选、可「只看待巩固」、可「随机一张」「遮住答案再背一遍」。
- 错题本：客观答错（最近一次作答）与主观标「再背背」自动进入；答对 / 标「记住了」自动移出；点「重做 / 重背」跳回对应题。
- 键盘（桌面）：客观题 `A–D`/`1–4` 作答、`←/→` 翻题、答完 `空格/回车` 下一题；主观题 `空格` 显示答案、`←/→` 翻卡、`1` 记住了、`2` 再背背、`R` 随机一张；按钮获得焦点时 `空格/回车` 走按钮自身点击（复制安全）。
- 主题：复用 `/assets/site-theme.js`（`tool-site:theme` 键）切换深浅色；首页倒计时按 `meta.examStart`（2027-01-09 09:00 +08:00）动态计算。
- 存储：`localStorage` 键 `bs14070:v1`，结构 `{ v:1, obj:{ [id]: { r:0|1, p: 选项下标, t } }, sub:{ [id]: 0|1 }, ui:{} }`；首页底部有「重置本机学习记录」。
- 无障碍：按钮语义、`aria-current`、`aria-pressed`、`role="status"` 反馈、`:focus-visible` 轮廓、`prefers-reduced-motion` 降级。

## 维护

```powershell
# 数据改了：先重建 data.js，再跑测试
& 'C:\Users\bokaichen\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 D:\code_xuexi\tmp\bs_pack\build_bs_data.py
node --test tests/bsPack.test.js tests/studyPack.test.js tests/skVerification.test.js tests/siteService.test.js tests/siteImages.test.js

# 改了资源内容 → 同步改 index.html 里的 ?v= 版本号（当前 bs.css / bs.js 为 ?v=3，data.js 为 ?v=2）
# 推送上线（本机走代理）
git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 fetch origin
git rebase origin/main
git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 push origin HEAD:main
```

- 不要修改 `tools/sk/` 与 `/sk` 路由；`/bs` 独立。
- 不要恢复被剔除的 15 道 ≥60 字主观题到速记版 / PDF；它们只在一览「全量」里出现；不要把口径改成「官方答案」。
- 本地验证脚本：`D:\code_xuexi\tmp\bs_pack\test_bs_v3_local.py`（桌面 1280 + 手机 390 触屏 + 375/360 窄屏；校验 72/87 题、模式切换、四种复制入口、剪贴板真实内容、execCommand 回退、toast）。
- 线上验证脚本：`D:\code_xuexi\tmp\bs_pack\verify_bs_v3_live.py`（结果写 `D:\code_xuexi\output\W530601\线上核验-2026-12-25-省考速记包bs-v3\`）。