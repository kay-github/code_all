import json
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
cfg = json.loads((ROOT / "config/universe.json").read_text(encoding="utf-8"))
p = pd.read_csv(ROOT / "data/prices.csv", dtype={"symbol": str})
v = pd.read_csv(ROOT / "data/valuations.csv", dtype={"symbol": str})
assert not p.duplicated(["symbol", "date"]).any()
assert not v.duplicated(["symbol", "date"]).any()
for key, group in cfg.items():
    symbols = [x[0] for x in group["members"]]
    for symbol in symbols:
        pp = p[p.symbol == symbol]
        vv = v[v.symbol == symbol]
        assert len(pp) > 250, symbol
        assert len(vv) > 250, symbol
        cutoff = (pd.Timestamp.now() - pd.Timedelta(days=7)).strftime("%Y-%m-%d")
        assert pp.date.max() >= cutoff, symbol
        assert pp.close.gt(0).all(), symbol
    print(key, "stocks", len(symbols), "prices", len(p[p.symbol.isin(symbols)]), "valuations", len(v[v.symbol.isin(symbols)]))
print("PASS")
