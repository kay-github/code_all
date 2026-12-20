# 14070 企业运营管理自习室（/sk）

面向四川省高等教育自学考试应用型省考课程 **14070 企业运营管理**（主考学校：成都文理学院，专业 W530601 工商企业管理专科，2025 版考试计划）的公开自习站点。

## 访问

- 线上地址：<https://1.688680.xyz/sk>
- 不需要密码、不需要登录。页面只引用同源静态资源，符合 `vercel.json` 中 `/sk` 的 CSP（禁止内联脚本 / 样式）。
- 路由与响应头集中在 `vercel.json` 的两条 `/sk` 规则：
  - `^/(?:sk/?|tools/sk/.*)$`：附加 CSP、`Cache-Control: private, no-store`、`X-Robots-Tag: noindex`；
  - `^/sk/?$`（host `1.688680.xyz`）→ `/tools/sk/index.html`。
- 旧的加密学习包接口 `/api/site/config?study=1` 已在 `lib/studyPack.js` 中停用，统一返回 `410`（不再需要 `STUDY_PASSWORD_V1`）。

## 文件结构

| 文件 | 作用 |
| --- | --- |
| `tools/sk/index.html` | 页面骨架：引入共享主题、样式、数据文件与 `study.js` |
| `tools/sk/style.css` | 全站样式（继承 `assets/workspace-theme.css` 的明暗主题变量） |
| `tools/sk/study.js` | 单页应用：hash 路由、题目渲染与判分、考试计时、错题本、备份导入导出 |
| `tools/sk/data/course.js` | `window.SK_COURSE`：官方信息、核验结论、时间线、18 条来源、12 章 38 节 90 个要点、公式、6 步学习流程、复习计划、使用说明 |
| `tools/sk/data/papers.js` | `window.SK_PAPERS`：4 套全卷真题共 154 题（2026-04、2024-10 全国卷 41+41；浙江 2025-10 41、贵州 2024-10 31），每题含答案与解析 |
| `tools/sk/data/practice.js` | `window.SK_PRACTICE`：62 单选、24 判断、5 计算（共 91 题，按章配套） |
| `tools/sk/data/recite.js` | `window.SK_RECITE`：68 张按 12 章整理的名词解释 / 简答 / 论述 / 计算模板 / 易错判断卡片；页面自动汇入 4 套真题全部 44 道主观题，共 112 张背诵卡 |
| `tests/studyPack.test.js` | 路由、公开无密码、CSP、数据完整性、页面渲染、**顶部标签栏点击导航（含移动端回归）**与判分的回归测试 |
| `tests/skVerification.test.js` + `tests/fixtures/14070-tup-toc.json` | 与清华出版社完整目录逐章逐节逐页码比对、串科词扫描、真题溯源与免责声明核验 |

所有数据都挂在 `window.SK_*` 全局变量上，新增资料只需改 `tools/sk/data/*.js`，不必改 `study.js`。

## 内容依据与边界

1. **教材依据**：四川省教育考试院《2025 年 10 月（252 次）》《2026 年 10 月（262 次）》两次考试课表、课程简表均列：14070 企业运营管理，教材《企业运营管理》，王磊等，清华大学出版社，2019 年版（ISBN 9787512138612）；2025 版 W530601 专业计划第 15 项列 14070 企业运营管理（2 学分）。12 章 38 节目录 / 页码取自清华大学出版社官方完整目录页 `bookcatalog?id=08227501`，并作为回归测试夹具固化。
    - **核验修正（2026-12-19）**：旧版误把出版社详情页截断的“11 章 3 节”当作完整目录，漏掉第 12 章“制造业发展与智能制造”和第 11 章第四、五节。已补齐并保持 12/12 章、38/38 节、页码全部匹配。
    - **边界**：27.3 次应用型省考独立大纲 / 教材清单尚未公开；同省同代码连续两次官方课程简表与 2025 版计划是当前可公开核验的最高置信依据，考前仍应以学校 / 助学点通知复核。
2. **考试安排**：27.3 次（273 次）省考，报考缴费 2026-12-16 至 12-22（35 元/科），准考证 2027-01-07 至 01-17，考试 2027-01-09 至 01-17，机（网）考。
3. **省考无公开历年卷**：成都文理学院继续教育学院未公开本校 14070 省考真题或大纲。站点收录 4 套全卷共 154 题：全国卷（2026-04、2024-10）与外省同代码卷（浙江 2025-10、贵州 2024-10，均已补齐为全卷）；外省卷教材版本（李新然 / 刘蕾等）与四川指定教材可能不同，已在页面显著位置说明。
4. **答案非官方**：所有真题原卷无官方答案，站点解析为自行整理、交叉核对；主观题给答题要点。发现错误应直接修正 `papers.js` 中对应题的 `answer` / `exp`。
5. **章节要点与章节练习**：按教材目录与公开考点编写的提纲和练习，不是教材原文；不得写成“押题 / 原题 / 官方答案”。每章至少 7 道客观练习（第 11 章 9 道）且至少 1 张自编背诵卡；新增第 12 章含 7 个要点、7 道客观练习、7 张背诵卡。

## 学习记录

- 存储键：`sk14070:v1`（localStorage），包含 `attempts`（作答）、`wrong`（错题）、`fav`（收藏）、`read`（已学章节）、`revealed`（已看答案）、`recite`（背诵卡片自评：`ok` / `mid` / `no`）、`exams` / `lastResult`（模考）、`exam`（进行中的模拟卷）、`ui`（筛选，含 `reciteType` / `reciteChapter` / `reciteStatus`）。
- 背诵页（`#/recite`）：卡片默认遮住答案，点“显示答案”对照；可自评“会了 / 有点模糊 / 不会”，按题型（名解、简答、论述、计算、易错、真题主观题）、章节、掌握程度筛选，支持“展开当前全部答案”与“随机抽一张背”；底部附 8 条计算题公式速记。
- 客观题答错自动进入错题本；重做答对自动移出；主观题可手动加入错题本。
- 无云端同步；错题本页提供 JSON 备份导出 / 导入。
- 模拟考试：随机 30 单选 + 20 判断，每题 2 分，60 分钟，倒计时按开始时间（`startedAt`）计算，刷新页面可继续。
- 首页“推荐学习流程（6 步）”：过章节要点 → 背主观题卡片 → 做章节练习 → 刷历年真题 → 限时模拟考试 → 错题回炉与二轮背诵；每步按钮直达对应页面。
- 备份导入导出已兼容旧版 `version: 1` 记录（缺失 `recite` 字段时自动补空对象）。

## 维护

- 修改前先读 `tools/sk/data/*.js` 了解结构；新增题目 id 不得重复。
- 新增或修改题目后运行：

```powershell
node --test tests/studyPack.test.js tests/skVerification.test.js
node --test tests/siteService.test.js tests/siteImages.test.js
```

- 部署：推送到 GitHub `main` 后由 Vercel 自动生产部署（项目 `code-all`）。部署后验证：

```powershell
curl.exe -sI https://1.688680.xyz/sk/ | findstr /I "HTTP content-security cache-control"
curl.exe -s https://1.688680.xyz/sk/ | Select-String "14070"
curl.exe -sI https://1.688680.xyz/tools/sk/data/course.js | findstr /I "HTTP content-type"
curl.exe -sI https://1.688680.xyz/tools/sk/data/recite.js | findstr /I "HTTP content-type"
```

- 本仓库其他模块（股票、指数情绪等）不要在本目录改动；`/sk` 保持不加入 `assets/site-defaults.js`。