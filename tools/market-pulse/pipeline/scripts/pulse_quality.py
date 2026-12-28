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


def merge_ths(samples, five_day=False):
    """Pool pages from one lunch break, retaining the newest valid row per code."""
    data = pd.concat(samples, ignore_index=True)
    codes = data["股票代码"].astype(str).str.strip().str.replace(r"\.0$", "", regex=True)
    valid = codes.str.fullmatch(r"\d{1,6}", na=False)
    data["股票代码"] = codes.str.zfill(6)
    if not five_day:
        valid &= pd.to_numeric(data["涨跌幅"].astype(str).str.rstrip("%"), errors="coerce").notna()
    fields = ["资金流入净额"] if five_day else ["净额", "成交额"]
    for field in fields:
        values = data[field].astype(str).str.strip().str.rstrip("万亿")
        valid &= pd.to_numeric(values, errors="coerce").notna()
    return data.loc[valid].drop_duplicates("股票代码", keep="last").copy()


def morning_flow(raw, day, five_day, fetch, clock):
    """Use only the current isolated run's raw tables. Never supplement with a prior day."""
    base = "stock_flow_ths_5d" if five_day else "stock_flow_ths"
    symbol = "5日排行" if five_day else "即时"
    paths = [raw / (base + suffix + ".csv") for suffix in ("", "_v2", "_v2_partial")]
    samples = []
    for path in sorted((p for p in paths if p.exists()), key=lambda p: p.stat().st_mtime_ns):
        try:
            samples.append(pd.read_csv(path, dtype=str))
        except pd.errors.EmptyDataError:
            continue
    for attempt in range(4):
        now = clock()
        if now.date().isoformat() != day or not "1135" <= now.strftime("%H%M") < "1300":
            raise ValueError("非当日午休窗口，禁止补采")
        if samples:
            data = merge_ths(samples, five_day)
            # Aim for almost the full paginated table, without lowering the 4900 floor.
            target = max(4900, max(map(len, samples)) * 0.98)
            print(f"[am] {symbol} {len(samples)} batches, {len(data)} valid unique stocks")
            if len(data) >= target or (attempt == 3 and len(data) >= 4900):
                return data
        if attempt == 3:
            break
        try:
            batch = fetch(symbol=symbol)
        except Exception as exc:
            print(f"[am] {symbol} retry {attempt + 1}: {type(exc).__name__}")
            continue
        if not batch.empty:
            batch.to_csv(raw / f"{base}_extra{attempt + 1}.csv", index=False, encoding="utf-8-sig")
            samples.append(batch)
    raise ValueError(f"午盘{symbol}去重后有效样本不足 4900，保留上次快照")
