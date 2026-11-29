import json
from pathlib import Path

import pandas as pd

from fetch_data import DATA, ROOT, get_json, VALUE

REPORTS = {
    "income": ("RPT_F10_FINANCE_GINCOME", ["TOTAL_OPERATE_INCOME_YOY", "PARENT_NETPROFIT", "PARENT_NETPROFIT_YOY"]),
    "balance": ("RPT_F10_FINANCE_GBALANCE", ["INVENTORY", "INVENTORY_YOY"]),
    "cashflow": ("RPT_F10_FINANCE_GCASHFLOW", ["NETCASH_OPERATE", "NETCASH_OPERATE_YOY", "CONSTRUCT_LONG_ASSET", "CONSTRUCT_LONG_ASSET_YOY"]),
}


def main():
    path = DATA / "fundamentals.json"
    if path.exists():
        existing = json.loads(path.read_text(encoding="utf-8"))
        generated = pd.Timestamp(existing.get("generated_at"))
        if pd.notna(generated) and (pd.Timestamp.now(tz="Asia/Shanghai") - generated).total_seconds() < 7 * 86400:
            print("Fundamentals are current; skipping refresh")
            return
    cfg = json.loads((ROOT / "config/universe.json").read_text(encoding="utf-8"))
    output = {"generated_at": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(), "groups": {}}
    for key, group in cfg.items():
        records = []
        for symbol, name in group["members"]:
            secucode = symbol[2:] + (".SH" if symbol.startswith("sh") else ".SZ")
            row = {"symbol": symbol, "name": name}
            for kind, (report, fields) in REPORTS.items():
                j = get_json(VALUE, {"reportName": report, "columns": "ALL", "filter": f'(SECUCODE="{secucode}")',
                                     "pageSize": 8, "sortColumns": "REPORT_DATE", "sortTypes": "-1"})
                rows = (j.get("result") or {}).get("data") or []
                if not rows:
                    continue
                latest = rows[0]
                row["report_date"] = latest["REPORT_DATE"][:10]
                row["notice_date"] = latest.get("NOTICE_DATE", "")[:10]
                for field in fields:
                    row[field] = latest.get(field)
                row[kind + "_history"] = [{k: r.get(k) for k in ["REPORT_DATE", "NOTICE_DATE", *fields]} for r in rows]
            records.append(row)
            print(key, symbol, row.get("report_date"), flush=True)
        df = pd.DataFrame(records)
        metrics = {}
        for field in ["TOTAL_OPERATE_INCOME_YOY", "PARENT_NETPROFIT_YOY", "INVENTORY_YOY", "NETCASH_OPERATE_YOY", "CONSTRUCT_LONG_ASSET_YOY"]:
            values = pd.to_numeric(df[field], errors="coerce").dropna() if field in df else pd.Series(dtype=float)
            metrics[field] = {"median": float(values.median()) if len(values) else None, "coverage": len(values) / len(df)}
        latest = df.report_date.mode().iloc[0] if len(df) else None
        output["groups"][key] = {"latest_report": latest, "metrics": metrics, "companies": records}
    (DATA / "fundamentals.json").write_text(json.dumps(output, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    main()
