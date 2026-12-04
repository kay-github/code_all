"""Public data adapters for the optical cycle watch."""
from datetime import date, timedelta
from math import isfinite
import re

import requests

EASTMONEY = "https://datacenter-web.eastmoney.com/api/data/v1/get"
KLINE = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
CNINFO = "https://www.cninfo.com.cn/new/hisAnnouncement/query"
LEADERS = {
    "300308": ("中际旭创", "9900022016"),
    "300502": ("新易盛", "9900026455"),
    "300394": ("天孚通信", "9900023911"),
}
BUYERS = {
    "Alphabet": "0001652044", "Amazon": "0001018724", "Meta": "0001326801", "Microsoft": "0000789019",
}
REPORTS = {
    "INCOME": "TOTAL_OPERATE_INCOME,OPERATE_COST,PARENT_NETPROFIT",
    "BALANCE": "INVENTORY,ACCOUNTS_RECE",
    "CASHFLOW": "NETCASH_OPERATE,CONSTRUCT_LONG_ASSET",
}


def public_json(url, *, params=None, form=None, headers=None):
    request_headers = {"User-Agent": "Mozilla/5.0", **(headers or {})}
    if form is None:
        response = requests.get(url, params=params, headers=request_headers, timeout=18)
    else:
        response = requests.post(url, data=form, headers=request_headers, timeout=18)
    response.raise_for_status()
    return response.json()


def em_rows(report, fields, selector, sort="REPORT_DATE", limit=14):
    doc = public_json(EASTMONEY, params={
        "reportName": report, "columns": fields, "filter": selector,
        "pageSize": limit, "sortColumns": sort, "sortTypes": -1,
    })
    return doc["result"]["data"]


def valid_rows(rows, start, end):
    points = {str(day): float(value) for day, value in rows if start <= str(day) <= end}
    if not points or not all(isfinite(value) and value > 0 for value in points.values()):
        raise ValueError("prices missing or invalid")
    return dict(sorted(points.items()))


def em_prices(secid, start, end, adjusted=False):
    data = public_json(KLINE, params={
        "secid": secid, "fields1": "f1,f2,f3,f4,f5,f6", "fields2": "f51,f52,f53",
        "fqt": 2 if adjusted else 0, "klt": 101,
        "beg": start.replace("-", ""), "end": end.replace("-", ""), "lmt": 2000,
    })["data"]["klines"]
    rows = [(parts[0], parts[2]) for parts in (line.split(",") for line in data)]
    return valid_rows(rows, start, end)


def prices(symbol, start, end, minimum):
    index = symbol == "sz399006"
    # Tencent can omit the requested end date for some symbols. Fetch one
    # extra calendar day and apply the actual cutoff in valid_rows below.
    tencent_end = (date.fromisoformat(end) + timedelta(days=1)).isoformat()
    try:
        node = public_json("https://ifzq.gtimg.cn/appstock/app/fqkline/get", params={
            "param": f"{symbol},day,{start},{tencent_end},780,hfq",
        })["data"][symbol]
        rows = node.get("hfqday") or (node.get("day") if index else None)
        bars = valid_rows([(row[0], row[2]) for row in (rows or [])], start, end)
        if len(bars) < minimum:
            raise ValueError("incomplete Tencent sample")
        return bars, "腾讯证券"
    except (requests.RequestException, KeyError, ValueError, TypeError):
        market = "1" if symbol.startswith("sh") else "0"
        bars = em_prices(f"{market}.{symbol[2:]}", start, end, adjusted=not index)
        if len(bars) < minimum:
            raise ValueError("incomplete Eastmoney sample")
        return bars, "东方财富"


def quarter_before(period, count=1):
    end_months = ("03-31", "06-30", "09-30", "12-31")
    year, day = int(period[:4]), period[5:]
    absolute = year * 4 + end_months.index(day) - count
    return f"{absolute // 4}-{end_months[absolute % 4]}"


def ratio(value, base):
    return round(100 * (value / base - 1), 2) if value is not None and base is not None and base > 0 else None


def percentage(value, base):
    return 100 * value / base if value is not None and base is not None and base > 0 else None


def difference(a, b):
    return round(a - b, 2) if a is not None and b is not None else None


def finance(code, as_of, after=None):
    statements = {}
    publication_cutoff = after or as_of
    for table, fields in REPORTS.items():
        rows = em_rows(f"RPT_DMSK_FN_{table}", f"REPORT_DATE,NOTICE_DATE,{fields}", f'(SECURITY_CODE="{code}")')
        statements[table] = {
            row["REPORT_DATE"][:10]: row for row in rows
            if row.get("NOTICE_DATE") and row["NOTICE_DATE"][:10] <= publication_cutoff
            and row["REPORT_DATE"][:10] <= as_of
        }
    common = set.intersection(*(set(rows) for rows in statements.values()))
    if not common:
        raise ValueError("no comparable reports")
    current = max(common)

    def value(table, period, field):
        item = statements[table].get(period, {}).get(field)
        return item if isinstance(item, (int, float)) and isfinite(item) else None

    def single(table, period, field):
        total = value(table, period, field)
        if period.endswith("03-31"):
            return total
        return difference(total, value(table, quarter_before(period), field))

    def margin(period):
        cost = single("INCOME", period, "OPERATE_COST")
        income = single("INCOME", period, "TOTAL_OPERATE_INCOME")
        return difference(100, percentage(cost, income))

    def days(period, balance_field, income_field):
        balance = value("BALANCE", period, balance_field)
        four = [single("INCOME", quarter_before(period, i), income_field) for i in range(4)]
        return 3.65 * percentage(balance, sum(four)) if balance is not None and None not in four and sum(four) > 0 else None

    def cash_conversion(period):
        return percentage(value("CASHFLOW", period, "NETCASH_OPERATE"), value("INCOME", period, "PARENT_NETPROFIT"))

    previous, year_ago = quarter_before(current), quarter_before(current, 4)
    p, prior_p, old_p = [single("INCOME", period, "PARENT_NETPROFIT") for period in (current, previous, year_ago)]
    revenue = single("INCOME", current, "TOTAL_OPERATE_INCOME")
    old_revenue = single("INCOME", year_ago, "TOTAL_OPERATE_INCOME")
    cash = value("CASHFLOW", current, "NETCASH_OPERATE")
    capex = value("CASHFLOW", current, "CONSTRUCT_LONG_ASSET")
    cash_rate = cash_conversion(current)
    return {
        "name": LEADERS[code][0], "period": current,
        "announced": max(rows[current]["NOTICE_DATE"][:10] for rows in statements.values()),
        "source": f"https://www.cninfo.com.cn/new/disclosure/stock?stockCode={code}&orgId={LEADERS[code][1]}",
        "profit": round(p / 1e8, 2) if p is not None else None,
        "revenueYoY": ratio(revenue, old_revenue), "profitYoY": ratio(p, old_p), "profitQoQ": ratio(p, prior_p),
        "priorProfitYoY": ratio(prior_p, single("INCOME", quarter_before(previous, 4), "PARENT_NETPROFIT")),
        "margin": margin(current), "marginYoY": difference(margin(current), margin(year_ago)),
        "priorMarginYoY": difference(margin(previous), margin(quarter_before(previous, 4))),
        "inventoryDaysYoY": difference(days(current, "INVENTORY", "OPERATE_COST"), days(year_ago, "INVENTORY", "OPERATE_COST")),
        "receivableDaysYoY": difference(days(current, "ACCOUNTS_RECE", "TOTAL_OPERATE_INCOME"), days(year_ago, "ACCOUNTS_RECE", "TOTAL_OPERATE_INCOME")),
        "cashYoY": ratio(cash, value("CASHFLOW", year_ago, "NETCASH_OPERATE")),
        "cashConversion": round(cash_rate, 2) if cash_rate is not None else None,
        "cashConversionYoY": difference(cash_rate, cash_conversion(year_ago)),
        "capexYoY": ratio(capex, value("CASHFLOW", year_ago, "CONSTRUCT_LONG_ASSET")),
    }


def cash_capex(name, cik, as_of):
    doc = public_json(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json",
                      headers={"User-Agent": "Toolsite Optical Cycle Watch market-data contact@688680.xyz"})
    gaap = doc["facts"]["us-gaap"]
    tag = "PaymentsToAcquireProductiveAssets" if name == "Amazon" else "PaymentsToAcquirePropertyPlantAndEquipment"
    rows = gaap[tag]["units"]["USD"]
    periods = {}
    start_month = 7 if name == "Microsoft" else 1
    for row in sorted(rows, key=lambda row: row["filed"]):
        if row.get("form") not in {"10-Q", "10-K"} or row["filed"] > as_of or not row.get("start"):
            continue
        start, end = date.fromisoformat(row["start"]), date.fromisoformat(row["end"])
        if start.month != start_month or start.day != 1 or not 80 <= (end - start).days <= 370:
            continue
        if end.isoformat()[5:] in {"03-31", "06-30", "09-30", "12-31"}:
            periods.setdefault(end.isoformat(), row)
    period = max(periods)

    def value(end):
        if end not in periods:
            return None
        cash = periods[end]["val"]
        if end.endswith("09-30" if start_month == 7 else "03-31"):
            return cash
        prior = periods.get(quarter_before(end))
        return cash - prior["val"] if prior else None

    row = periods[period]
    accession = row["accn"]
    return {"name": name, "period": period, "announced": row["filed"],
            "cashCapex": round(value(period) / 1e9, 2) if value(period) is not None else None,
            "capexYoY": ratio(value(period), value(quarter_before(period, 4))),
            "priorCapexYoY": ratio(value(quarter_before(period)), value(quarter_before(period, 5))),
            "source": f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{accession.replace('-', '')}/{accession}-index.htm"}


def disclosures(code, as_of):
    name, org = LEADERS[code]
    start = (date.fromisoformat(as_of) - timedelta(days=35)).isoformat()
    doc = public_json(CNINFO, form={
        "pageNum": 1, "pageSize": 50, "column": "szse", "tabName": "fulltext",
        "stock": f"{code},{org}", "seDate": f"{start}~{as_of}",
    }, headers={"Referer": "https://www.cninfo.com.cn/"})
    output = []
    pattern = r"生产经营|投资者关系|业绩说明|业绩预告|业绩快报|(?:年度|季度|半年度)报告$|合同|扩产|投资项目|减值|异常波动"
    rows = doc["announcements"] or []
    if not rows:
        # No names returned by a newly broken stock filter must not pass as a monitored feed.
        link = f"https://www.cninfo.com.cn/new/disclosure/stock?stockCode={code}&orgId={org}"
        return {"name": name, "items": [], "source": link}
    for row in rows:
        title, path = row["announcementTitle"], row["adjunctUrl"]
        if row["secCode"] == code and re.search(pattern, title) and re.fullmatch(r"finalpage/\d{4}-\d{2}-\d{2}/\d+\.PDF", path, re.I):
            output.append({"name": name, "date": path.split("/")[1], "title": title,
                           "source": f"https://static.cninfo.com.cn/{path}"})
    return {"name": name, "items": output}
