from datetime import datetime
import argparse
import json
import os

from live import build, call, RELEASE
from market import CN, read_market, refresh_market, market_delta

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--verify-id")
    opts=parser.parse_args()
    secret=os.environ.get("MONITOR_SECRET","").strip()
    if not secret: raise RuntimeError("MONITOR_SECRET missing")
    state=call(secret)
    if state["release"]!=RELEASE: raise RuntimeError("production version mismatch")
    m=read_market(state.get("market"))
    stamp=datetime.now(CN)
    failure=None
    try: m,quality=refresh_market(m,stamp)
    except Exception as exc:
        quality="failed"
        failure=f"{type(exc).__name__}: {str(exc)[:110]}"
    r=build(m,state,quality,stamp)
    result=call(secret,{"revision":state["revision"],"report":r,"market":market_delta(m)})
    if result["hash"]!=r["hash"]: raise RuntimeError("published checksum mismatch")
    print(json.dumps({"dataDate":r["dataDate"],"state":quality,"sha256":r["hash"],"openingDate":r["openingDate"],"alerts":result["alerts"]},ensure_ascii=False),flush=True)
    if "uncertain" in result["alerts"]: raise RuntimeError("push delivery could not be confirmed")
    if opts.verify_id:
        result=call(secret,{"test":opts.verify_id})
        print(f'PUSHPLUS_E2E={result["result"]}',flush=True)
        if result["result"] not in ("accepted","duplicate"): raise RuntimeError("test alert unsuccessful")
        again=call(secret,{"test":opts.verify_id})
        if again["result"]!="duplicate": raise RuntimeError("repeat send was not suppressed")
        print("PUSHPLUS_DUPLICATE=blocked",flush=True)
    if failure: raise RuntimeError(failure)
    if quality=="source_pending": raise RuntimeError("latest complete trading session still awaiting corroboration")

if __name__=="__main__":
    main()
