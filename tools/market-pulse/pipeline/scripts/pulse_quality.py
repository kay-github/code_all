"""Shared checks for the complete market snapshot, before aggregation."""
import pandas as pd


def unique_sina(frame):
    frame = frame[frame["symbol"].str.fullmatch(r"(?:sh6\d{5}|sz(?:00|30)\d{4}|bj[489]\d{5})", na=False)].copy()
    frame["code6"] = frame["symbol"].str[2:]
    # Pages are ranked by a moving net amount. The same code can cross a
    # page boundary. Discard incomplete copies and keep the later valid row.
    fields = ["amount", "r0_net", "r3_net"]
    for key in fields:
        frame[key] = pd.to_numeric(frame[key], errors="coerce")
    repeated = frame.duplicated("code6", keep=False)
    if repeated.any():
        valid = frame[fields].notna().all(axis=1) & (frame.amount >= 0)
        codes = frame.loc[repeated, "code6"]
        if not codes.isin(frame.loc[valid, "code6"]).all():
            raise ValueError("重复股票没有完整的资金流记录")
        frame = frame.loc[~repeated | valid].drop_duplicates("code6", keep="last")
        print(f"[sina] deduplicated {codes.nunique()} symbols")
    if frame.empty:
        raise ValueError("新浪资金流无有效股票")
    return frame


def check_morning_quotes(quotes, day):
    for symbol in ("sh000001", "sz399001"):
        stamp = quotes.get(symbol, {}).get("quote_time", "")
        if not (len(stamp) == 14 and stamp.isdigit() and stamp[:8] == day.replace("-", "")
                and "1129" <= stamp[8:12] < "1300"):
            raise ValueError(f"{symbol} 缺少当日午间行情，拒绝发布 {stamp}")


def stock_breadth(stocks, limits, day):
    # THS excludes some non-trading symbols. Do not infer suspension counts
    # or Legu-specific fields from missing quotes.
    changes = pd.to_numeric(stocks["涨跌幅"].astype(str).str.rstrip("%"), errors="coerce")
    if changes.count() < 4900 or limits.get("date") != day.replace("-", ""):
        raise ValueError("备用涨跌统计的覆盖或日期未通过校验")
    return {
        "source": "ths_em", "coverage": int(changes.count()),
        "up": int((changes > 0).sum()), "down": int((changes < 0).sum()),
        "flat": int((changes == 0).sum()), "suspended": None,
        "limit_up": int(limits["zt_count"]), "limit_down": int(limits["dt_count"]),
        "real_limit_up": None, "real_limit_down": None, "active": None,
    }
