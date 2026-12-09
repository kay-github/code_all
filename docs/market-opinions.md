# 市场多空观点看板

- 独立页面为 `/market-opinions/`，首页「研究与情景」提供入口。
- 使用网格交易管理器和 333 投资理论已有的账号与登录会话。看板仅向登录者显示自己的数据。
- 点位支持多个说明与数值。卡片中默认折叠，变更历史在「操作」菜单内查看。手机可横向滑动三栏，使用同一菜单切换阵营或调整顺序。
- 导出的 JSON 含人物 ID、阵营、阵营内顺序、观点、点位、更新时间和历史。导入会先验证文件，确认后追加新 ID，跳过已有 ID。
- 云端保存成功后可在同账号的其他设备读取。如果两台设备同时修改，后提交的页面会提示版本冲突，并提供导出待保存数据和加载云端版本的入口。

## 存储与部署

看板使用现有的 `/api/grid/auth` 及 `grid_session`。请求 `/api/grid/state?tool=market-opinions` 时进入看板处理逻辑，复用已部署的 Serverless Function。每个账号单独存入私有 Vercel Blob 的 `market-opinions/v1/accounts/{userId}.json`，使用版本号与 Blob ETag 条件写入。看板数据独立于网格交易和 333 账本。

复用生产环境的 `BLOB_READ_WRITE_TOKEN` 与 `GRID_SESSION_SECRET` 即可。无需新增数据库表、环境变量或 Vercel Function。每账号支持 2,000 人，含历史的云端快照上限为 3.5 MB。达到容量上限可先导出完整备份，再精简看板。

运行 `node --test tests/marketOpinions.test.mjs tests/gridService.test.js` 验证保存、历史、排序、导入和账号隔离。按仓库流程推送 `main`，待 Vercel 生产部署就绪后验证正式域名。
