import argparse
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
NOTIFY_URL = "https://1.688680.xyz/api/top-radar?action=notify"


def classify(heat, drawdown, profit_growth):
    if profit_growth is not None and profit_growth < -0.10 and drawdown is not None and drawdown < -0.15:
        return "double_kill"
    if heat >= 60:
        return "overheat"
    if drawdown is not None and drawdown < -0.20:
        return "deep_pullback"
    if heat < 35:
        return "cooling"
    return "neutral"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--init", action="store_true", help="initialize state without notifications")
    args = parser.parse_args()
    analysis = json.loads((DATA / "analysis.json").read_text(encoding="utf-8"))
    fundamentals = json.loads((DATA / "fundamentals.json").read_text(encoding="utf-8")) if (DATA / "fundamentals.json").exists() else {"groups": {}}
    state_path = DATA / "push_state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
    next_state = dict(state)
    bj = timezone(timedelta(hours=8))
    now = datetime.now(bj)
    messages = []
    monitor = {"generated_at": now.isoformat(), "groups": {}}
    for key, group in analysis["groups"].items():
        latest = group["latest"]
        date = group["latest_date"]
        age = (now.date() - datetime.strptime(date, "%Y-%m-%d").date()).days
        if age > 5:
            monitor["groups"][key] = {"status": "stale", "last_business_date": date, "age_days": age}
            continue
        phase = group["phase"]
        signal = {"phase": phase, "date": date, "heat": round(group["heat_score"], 1),
                  "drawdown": latest["drawdown"], "profit_growth_1y": latest["profit_growth_1y"],
                  "pb_percentile_3y": latest["pb_percentile_3y"], "quality_ok": latest["quality_ok"] if "quality_ok" in latest else group["quality"]["valuation_coverage_positive_pe"] >= 0.5}
        monitor["groups"][key] = signal
        old_phase = state.get(key, {}).get("phase")
        important = phase in ("overheat", "double_kill", "deep_pullback")
        recovered = old_phase in ("overheat", "double_kill", "deep_pullback") and phase not in ("overheat", "double_kill", "deep_pullback")
        if important and old_phase != phase and signal["quality_ok"]:
            label = {"double_kill": "戴维斯双杀确认", "overheat": "产业过热警戒", "deep_pullback": "深度回撤警报"}[phase]
            metrics = fundamentals.get("groups", {}).get(key, {}).get("metrics", {})
            def pct(field):
                value = metrics.get(field, {}).get("median")
                return "—" if value is None else f"{value:.1f}%"
            def value_pct(value):
                return "—" if value is None else f"{value:.1%}"
            pb_text = "—" if signal["pb_percentile_3y"] is None else f"{signal['pb_percentile_3y']:.0f}%"
            content = (f"{group['config']['name']}：{label}\n交易日：{date}\n"
                       f"过热温度：{signal['heat']}/100\n较高点回撤：{value_pct(signal['drawdown'])}\n"
                       f"PB三年分位：{pb_text}\n隐含净利润同比：{value_pct(signal['profit_growth_1y'])}\n"
                       f"最新财报：营收{ pct('TOTAL_OPERATE_INCOME_YOY') } / 存货{ pct('INVENTORY_YOY') } / 购建长期资产现金{ pct('CONSTRUCT_LONG_ASSET_YOY') }\n\n"
                       "请核查产品价格、库存、现金流与扩产，不要只看反弹。\nhttps://1.688680.xyz/industry-heat")
            messages.append((f"{label}｜{group['config']['name']}", content))
        elif recovered and signal["quality_ok"]:
            messages.append((f"风险状态降级｜{group['config']['name']}",
                             f"{group['config']['name']}已从{old_phase}转为{phase}，交易日{date}。\n降级不等于基本面出清，请继续核查供给证据。\nhttps://1.688680.xyz/industry-heat"))
        if not state.get(key) or old_phase != phase or state.get(key, {}).get("date") != date:
            next_state[key] = signal
    token = os.environ.get("MONITOR_SECRET")
    results = []
    if token:
        for title, content in messages:
            req = Request(NOTIFY_URL, data=json.dumps({"title": title, "content": content}).encode(),
                          headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
            try:
                with urlopen(req, timeout=30) as response:
                    ok = 200 <= response.status < 300
                    results.append({"title": title, "ok": ok})
            except Exception as exc:
                print("push failed", exc)
                results.append({"title": title, "ok": False})
        if any(not x["ok"] for x in results):
            raise RuntimeError("notification failed; push state not saved")
    elif messages and not args.init:
        raise RuntimeError("MONITOR_SECRET missing; notifications not sent; push state not saved")
    state_path.write_text(json.dumps(next_state, ensure_ascii=False, indent=2), encoding="utf-8")
    monitor["notifications"] = results
    (DATA / "monitor.json").write_text(json.dumps(monitor, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(monitor, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
