# 全市场非货币 ETF 申赎背景（辅助）

此目录是 GitHub Actions 使用的全市场更新管线。`apps/national-team-etf/market_flow/` 是国家队 ETF 正式发布的源码快照，由其发布回执校验。

## 运行

```bash
python -m pip install -r apps/etf-market-flow/requirements-market-flow.txt
python -m unittest discover -s apps/etf-market-flow
python -X utf8 apps/etf-market-flow/market_flow_update.py --trade-date 20261127 --out study-output
```

生产输出到 `tools/national-team-etf/data/market_flow/`。

- `latest.json`：页面读取的最新一期
- `reports/etf_flow_YYYYMMDD.json/.csv/.md`：按日留存
- `history.csv`：每日汇总

## 口径边界

- 清算导致的份额注销在报告的 `excluded_liquidations` 单列，按交易日、证券代码、清算报告的最后运作日份额及当日零余额逐项核验。未核实的份额变化仍须估值，缺价则中止发布。
- 上交所按统计日读取 ETF 规模，`TOT_VOL` 单位为万份。首轮每页 2,000 条，若请求失败、响应无法解析或校验不通过，分别等待 2 秒、6 秒后改用每页 500 条重新读取当日全部记录。核对页码、总数、日期、代码唯一性和份额，三次均失败时保留旧报告并报错。
- 沪深份额均来自交易所。深交所优先使用官网基金子域的 XLSX 导出，失败时改用官网主域的同一导出接口。两日日期和份额单位同时通过校验才计算差值。交易日历与净值等继续通过 AkShare 读取，排除货币 ETF。
- 份额变化 × 净值/市价是**估算**，不是原始申赎成交额。
- 全市场总量包含债券、商品、跨境；`summary.stock_net_flow_yi` 才是股票型。
- 不能识别买卖主体，身份仍为 I0；不能替代核心 15 只正式份额。
