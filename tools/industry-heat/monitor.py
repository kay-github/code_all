import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"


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
    state_path = DATA / "push_state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
    next_state = dict(state)
    bj = timezone(timedelta(hours=8))
    now = datetime.now(bj)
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
                  "pb_percentile_3y": latest["pb_percentile_3y"], "quality_ok": group["quality"]["valuation_coverage"] >= 0.8}
        monitor["groups"][key] = signal
        next_state[key] = signal
    state_path.write_text(json.dumps(next_state, ensure_ascii=False, indent=2), encoding="utf-8")
    monitor["notifications"] = []
    (DATA / "monitor.json").write_text(json.dumps(monitor, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(monitor, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
