"""Run and verify the existing market pipelines in a clean GitHub Actions checkout."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
ETF = 'national-team-etf'
FUND = 'fund-dragon-recovery'
SITE = 'https://1.688680.xyz'
META = {ETF: 'gjd-build-id', FUND: 'fund-track-build'}
CHINA = timezone(timedelta(hours=8))
PAGES = {
    ETF: {'/gjd/': 'index.html', '/gjd/cycle': 'cycle.html',
          '/tools/national-team-etf/segments.html': 'segments.html'},
    FUND: {'/jjhc': 'index.html', '/fund-dragon-recovery': 'index.html'},
}
MARKET_DATA = {
    ETF: ('latest.json', 'official_flow.csv', 'inventory.csv', 'position.csv', 'position-reference.json', 'intraday/baseline15.json',
          'intraday/latest.json', 'intraday/postclose.json'),
    FUND: ('latest.json', 'observations.csv'),
}


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def summary(message):
    print(message, flush=True)
    if path := os.getenv('GITHUB_STEP_SUMMARY'):
        with open(path, 'a', encoding='utf-8') as log:
            log.write(message + '\n\n')


def app(name):
    return REPO / 'apps' / name


def web(name):
    return REPO / 'tools' / name


def run(name, *args, check=True):
    result = subprocess.run([sys.executable, '-X', 'utf8', *args], cwd=app(name), text=True,
                            encoding='utf-8', stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.stdout:
        print(result.stdout, end='', flush=True)
    if check and result.returncode:
        raise subprocess.CalledProcessError(result.returncode, result.args, output=result.stdout)
    return result


def git(*args):
    return subprocess.check_output(['git', *args], cwd=REPO, text=True, encoding='utf-8').strip()


def release(name):
    return read(web(name) / 'data/release.json')


def write_status(name, status, as_of=None, expected=None, error=None):
    path = web(name) / 'data/status.json'
    payload = {
        'schema_version': 1,
        'job': name,
        'status': status,
        'asOf': as_of,
        'expected': expected,
        'checkedAt': datetime.now(CHINA).strftime('%Y-%m-%dT%H:%M:%S+08:00'),
        'error': error,
    }
    if path.exists():
        try:
            old = read(path)
        except Exception:
            old = {}
        if all(old.get(key) == payload[key] for key in ('status', 'asOf', 'expected', 'error')):
            return path
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    return path


def day_from_indices(cutoff):
    from v2_sources import kline, rows_of

    start = (cutoff - timedelta(days=21)).isoformat()
    end = cutoff.isoformat()
    codes = ('sh000300', 'sz399006')
    with ThreadPoolExecutor(max_workers=2) as pool:
        records = list(pool.map(lambda code: kline(code, start, end, 20), codes))
    dates = [
        max((r[0] for r in rows_of(record, code) if r[0] <= end), default=None)
        for code, record in zip(codes, records)
    ]
    if dates[0] is None or dates[0] != dates[1]:
        raise RuntimeError(f'沪深基准交易日无法共同确认: {dates}')
    return dates[0]


def publish(paths, name, message, strict=True):
    files = sorted({Path(path).relative_to(REPO).as_posix() for path in paths})
    if git('diff', '--cached', '--name-only'):
        raise RuntimeError('云端暂存区预期为空')
    git('add', '--', *files)
    if not git('diff', '--cached', '--name-only'):
        return
    git('config', '--local', 'user.name', 'github-actions[bot]')
    git('config', '--local', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
    git('commit', '-m', message)
    if strict and git('diff', '--name-only'):
        raise RuntimeError('发布白名单之外出现未预期的工作区改动')

    for _ in range(3):
        git('fetch', 'origin', 'main')
        parent = git('rev-parse', 'HEAD^')
        # Disjoint site updates can land while the collector runs. Never rebuild
        # the commit on top of newer inputs or outputs of the same pipeline.
        protected = [f'apps/{name}', f'tools/{name}', 'scripts/market-cloud-update.py', *files]
        if git('diff', '--name-only', parent, 'origin/main', '--', *protected):
            raise RuntimeError(f'{name} 有更新的源码或产物，请从 main 重新运行')
        git('rebase', 'origin/main')
        if subprocess.run(['git', 'push', 'origin', 'HEAD:main'], cwd=REPO).returncode == 0:
            summary(f'已提交 {git("rev-parse", "--short", "HEAD")}')
            return
        time.sleep(3)
    raise RuntimeError('推送 main 失败')


def sha(body):
    return hashlib.sha256(body.replace(b'\r\n', b'\n')).hexdigest()


POSTCLOSE_VOLATILE_KEYS = frozenset({'build_id', 'built_at', 'generated_at'})


def strip_postclose_volatile(value):
    """Drop rebuild-only fields so identical provisional data cannot force a commit."""
    if isinstance(value, dict):
        return {k: strip_postclose_volatile(v) for k, v in value.items() if k not in POSTCLOSE_VOLATILE_KEYS}
    if isinstance(value, list):
        return [strip_postclose_volatile(v) for v in value]
    return value


def same_postclose(prior, result):
    return strip_postclose_volatile(prior) == strip_postclose_volatile(result)


def proposed_exchange_history(state):
    """Same payload save_etf_history writes, built in memory for a dry comparison."""
    from v2_common import DATA, digest
    manifest = Path(read(DATA / 'raw_latest.json')['manifest'])
    source = read(manifest)
    ref = source['exchange_history']
    archive = read(manifest.parent / ref['file'])
    if digest(archive) != ref['hash']:
        raise ValueError('交易所原始留档哈希不一致')
    return {'source_manifest_hash': digest(source), 'exchange_history_hash': ref['hash'], 'exchange_history': archive}


def normalize_exchange_history(payload):
    if not isinstance(payload, dict):
        return payload
    out = {k: v for k, v in payload.items() if k not in {'source_manifest_hash', 'exchange_history_hash'}}
    history = out.get('exchange_history')
    if isinstance(history, dict):
        history = dict(history)
        history.pop('parent_manifest_hash', None)
        items = history.get('items')
        if isinstance(items, dict):
            history['items'] = {
                code: {**item, 'observations': {
                    day: {k: v for k, v in obs.items() if k != 'fetched_at'}
                    for day, obs in (item.get('observations') or {}).items()}}
                for code, item in items.items()
            }
        out['exchange_history'] = history
    return out


def same_exchange_history(state):
    path = state / 'exchange-history.json'
    if not path.exists():
        return False
    try:
        return normalize_exchange_history(read(path)) == normalize_exchange_history(proposed_exchange_history(state))
    except Exception:
        return False


def fetch(path):
    req = urllib.request.Request(
        SITE + path + '?verify=' + str(time.time_ns()),
        headers={'User-Agent': 'Market release verifier', 'Cache-Control': 'no-cache'},
    )
    with urllib.request.urlopen(req, timeout=20) as response:
        if response.status != 200:
            raise RuntimeError(f'{path}: HTTP {response.status}')
        return response.read()


def verify(name, *, provisional=False, attempts=30):
    receipt_path = f'/tools/{name}/data/release.json'
    expected = release(name)
    postclose = f'/tools/{name}/data/postclose/latest.json'
    marker_path = postclose if provisional else receipt_path
    marker = read(REPO / marker_path.lstrip('/'))
    build_id = marker['build_id']

    def check(path, digest):
        if sha(fetch(path)) != digest:
            raise ValueError(f'{path} 的公开文件哈希与已提交版本不一致')

    for attempt in range(attempts):
        try:
            if json.loads(fetch(marker_path)) != marker:
                raise ValueError(f'{marker_path} 尚未更新到 {build_id}')
            if provisional:
                check(postclose, sha((REPO / postclose.lstrip('/')).read_bytes()))
            else:
                targets = [(url, expected['files'][f'tools/{name}/{filename}'])
                           for url, filename in PAGES[name].items()]
                targets.extend((f'/tools/{name}/data/{filename}',
                                expected['files'][f'tools/{name}/data/{filename}'])
                               for filename in MARKET_DATA[name])
                with ThreadPoolExecutor(max_workers=4) as pool:
                    list(pool.map(lambda item: check(*item), targets))
                meta = f'<meta name="{META[name]}" content="{build_id}">'.encode()
                if meta not in fetch(next(iter(PAGES[name]))):
                    raise ValueError('线上页面构建号不一致')
            summary(f'生产核验通过 · {name} · {marker["business_date"]} · {build_id}')
            return
        except (OSError, ValueError, RuntimeError) as exc:
            if attempt == attempts - 1:
                raise
            if attempt % 5 == 0:
                print(f'等待生产版本 {build_id}: {exc}', flush=True)
            time.sleep(10)


def seed_etf():
    from v2_common import DATA, digest, read_json, write_json

    state = app(ETF) / 'cloud-state'
    history = read(state / 'exchange-history.json')
    checkpoint = DATA / 'official-history-checkpoint'
    snapshot = history['exchange_history']
    if digest(snapshot) != history['exchange_history_hash']:
        raise ValueError('交易所历史检查点哈希不一致')
    write_json(checkpoint / 'exchange_history.json', snapshot)
    manifest = checkpoint / 'manifest.json'
    write_json(manifest, {
        'end': snapshot['end'], 'source_manifest_hash': history['source_manifest_hash'],
        'exchange_history': {'file': 'exchange_history.json', 'hash': digest(snapshot)},
    })
    write_json(DATA / 'raw_latest.json', {'manifest': str(manifest)})
    for filename in ('latest.json', 'baseline15.json', 'postclose.json'):
        current = read(web(ETF) / 'data/intraday' / filename)
        saved = read_json(state / ('intraday-' + filename)) or {}
        chosen = max((current, saved), key=lambda x: x.get('generated_at') or '')
        write_json(DATA.parent / 'intraday' / filename, chosen)
    from v2_pulse5 import HISTORY
    pulse = read(web(ETF) / 'data/latest.json')['position'].get('pulse5', {})
    write_json(HISTORY, {k:pulse[k] for k in ('days','rule','tencent5') if k in pulse})
    postclose = read(web(ETF) / 'data/postclose/latest.json')
    write_json(DATA.parent / 'postclose/latest.json', postclose)
    return state


def save_etf_history(state):
    from v2_common import DATA, digest, write_json

    manifest = Path(read(DATA / 'raw_latest.json')['manifest'])
    source = read(manifest)
    ref = source['exchange_history']
    archive = read(manifest.parent / ref['file'])
    if digest(archive) != ref['hash']:
        raise ValueError('交易所原始留档哈希不一致')
    output = state / 'exchange-history.json'
    write_json(output, {
        'source_manifest_hash': digest(source), 'exchange_history_hash': ref['hash'],
        'exchange_history': archive,
    })
    return output


def position_config():
    return read(app(ETF) / 'config/position.json')


def matches_response(r, day):
    return (r and r.get('version')=='1.0' and r.get('complete') and r.get('date')==day
            and (r.get('latest') or {}).get('date')==day
            and set(r['latest'].get('tiers',{}))=={'1.5','1.8','2.0'})


def matches_release(receipt):
    config = app(ETF) / 'config/position.json'
    return (receipt.get('response_version')=='1.0' and receipt.get('response_date')==receipt.get('business_date')
            and receipt.get('position_version') == position_config()['version']
            and receipt.get('position_date') == receipt.get('business_date')
            and receipt.get('files', {}).get(config.relative_to(REPO).as_posix()) == sha(config.read_bytes()))


def matches_position(pos, day):
    cfg = position_config()
    def valid(item, k):
        rule = item.get('rule') or {}
        return (item.get('complete') and item.get('date') == day and item.get('version') == cfg['version']
                and rule.get('multiple') == k and all(rule.get(f) == cfg[f] for f in ('minimum','volume_days'))
                and item.get('retained_units') is not None and bool(item.get('groups', {}).get('retained')))
    return (valid(pos, cfg['multiple']) and pos['rule'].get('comparisons') == cfg['comparisons']
            and all(valid(pos.get('comparisons', {}).get(str(k), {}), k) for k in cfg['comparisons']))


def pulse_ready(pos, day):
    p = pos.get('pulse5') or {}
    return (p.get('date') == day and p.get('complete') and
            all(row.get('augmented_units') is not None and row.get('groups',{}).get('augmented')
                and (row.get('valuation') or (row.get('ledger') or [{}])[-1]).get('date') == day
                for row in (pos, *pos.get('comparisons',{}).values())))


def position_summary(snapshot, day, provisional=False):
    pos = snapshot.get('position') or {}
    prefix = '盘后试算' if provisional else '次晨复核'
    pulse = pos.get('pulse5') or {}
    for date, codes in sorted(pulse.get('tencent5', {}).items()):
        if date == day:
            summary(f'{date} · 腾讯分时补档 · ' + '、'.join(sorted(codes)))
    if pulse.get('gaps'):
        summary('五分钟分时仍缺交易日 · ' + '、'.join(pulse['gaps']))
    hits = pulse.get('hits', pulse.get('days',{}).get(day))
    if pulse.get('date') == day and hits is not None:
        summary('五分钟脉冲 · 方向未知 · '+('、'.join(
            c+' '+','.join(x['time'] for x in bars) for c,bars in hits.items()) or '无达标'))
    else:
        summary('五分钟脉冲缺档，暂停含脉冲试算')
    if pos.get('date') != day:
        raise RuntimeError(f'{prefix} · 持仓模型业务日不一致')
    if not pos.get('complete'):
        if provisional and not snapshot.get('official', {}).get('complete'):
            summary(f"{day} · 等待完整交易所份额 · {pos.get('reason')}")
            return
        raise RuntimeError(f"{prefix} · 缺少多口径持仓 · {pos.get('reason')}")
    z=snapshot.get('response')
    if not matches_response(z,day):
        raise RuntimeError(f'{prefix} · 承接效率数据不完整或版本错位')
    q=z['latest']
    for key,info in q['tiers'].items():
        bp='分母不足 100 亿' if info['bp'] is None else f"{info['bp']:+.1f} bp / 百亿"
        summary(f"{day} {prefix} · {key} 倍 · {bp} · 五日净流入 {q['net5']:+.2f} 亿 · "
                f"沪深300 {q['ret5']:+.2f}% · 剔除最强日 {q['exbest']:+.2f}% · 上涨 {q['breadth']}/5 · "
                f"响应转强 {info['fast']} · 短期接力 {info['drain']} · 持续接力 {q['sustain']}")
    if not matches_position(pos, day):
        raise RuntimeError(f'{prefix} · 持仓模型版本、日期或对照档与当前配置不一致')
    for k in ('1.8','1.5','2.0'):
        p = pos if k=='1.8' else pos.get('comparisons',{}).get(k,{})
        if not p.get('complete') or p.get('date')!=day or p['rule']['multiple']!=float(k):
            raise RuntimeError(f'{prefix} · {k} 倍持仓缺失或日期不一致')
        groups = p['groups']['retained']
        if abs(sum(r['value_yi'] for r in groups)-p['retained_yi'])>1e-6:
            raise RuntimeError(f'{prefix} · {k} 倍指数结构未对齐')
        shares = '、'.join(f"{r['name']} {r['ratio']:.2%}" for r in groups if r['ratio'] is not None)
        role = '主参考' if k=='1.8' else '对照'
        summary(f"{day} {prefix} · {role} {k} 倍 · 资金身份未知 · 留存 {p['retained_units']:.2f} 份 · "
                f"仅同步留存 {p['sync_retained_units']:.2f} 份 · 窗口净增 {p['window_units']:.2f} 份 · "
                f"今日达标 {len(p['all_hits'])}/15 · 留存结构 {shares or '占比不可用'}")
        book = p.get('valuation') if provisional else (p.get('ledger') or [None])[-1]
        if not book or book.get('date')!=day:
            raise RuntimeError(f'{k} 倍模拟账本与当日数据不一致')
        for key,name in [('daily','日线'),('augmented','含脉冲')]:
            if key not in book:
                continue
            b=book[key]
            if abs(b['value']-b['net_cash']-b['pnl'])>1e-6 or abs(b['pnl']-b['realized']-b['floating'])>1e-6:
                raise RuntimeError('模拟盈亏核对失败')
            summary(f"{k} 倍{name}模拟 · 剩余成本 {b['cost']:.2f} 亿 · 市值 {b['value']:.2f} 亿 · 浮盈亏 {b['floating']:+.2f} 亿 · 累计 {b['pnl']:+.2f} 亿")
        if p.get('augmented_units') is not None:
            summary(f"{k} 倍含脉冲试算 {p['augmented_units']:.2f} 份 · 相对日线 {p['augmented_units']-p['retained_units']:+.2f} 份")
        for warning in p['warnings']:
            summary(f'{k} 倍复核提示 · '+warning)
    summary(f"10 只历史样本 · 中性 {pos['neutral_units']:.2f} 份 · 1.8 倍同步净增 {pos['pulse_units']:.2f} 份 · "
            f"宽松 {pos['relaxed_units']:.2f} 份 · 各口径不可相加")


def etf_work(task, end, state, rebuild):
    from v2_common import write_json
    from pipeline import latest
    from update import POSTCLOSE, publish_provisional, supersede_previous

    public_postclose = web(ETF) / 'data/postclose/latest.json'
    official = release(ETF)
    if task == 'etf-close':
        if not matches_release(official):
            raise RuntimeError('正式页与当前持仓配置不一致，须先复核正式版')
        prior = read(public_postclose)
        prior_close = prior.get('business_date') or ''
        official_day = official['business_date']
        if end <= official_day:
            summary(f'正式区已覆盖 {end}（正式业务日 {official_day}），不重复盘后发布')
            return
        if end < prior_close:
            summary(f'已有更晚盘后快照 {prior_close}，覆盖 {end}')
            return
        if end == prior_close:
            complete_evening = (
                prior.get('stage') == 'postclose_evening'
                and bool((prior.get('official') or {}).get('complete'))
                and matches_response(prior.get('response'),end)
                and matches_position(prior.get('position') or {}, end)
                and pulse_ready(prior.get('position') or {}, end)
            )
            if complete_evening:
                summary(f'晚间值已完整覆盖 {end}，核对生产文件')
                verify(ETF, provisional=True)
                return
            summary(f'已有同日 {prior.get("stage") or "初值"}，重跑升级为晚间值')
        run(ETF, 'collect_data.py', '--end', end)
        run(ETF, 'pipeline.py')
        analysis, path = latest()
        if analysis['end'] != end:
            raise RuntimeError('采集构建的业务日与盘后业务日不一致')
        result = publish_provisional(analysis, path, False)
        result['position_version'] = position_config()['version']
        position_summary(result, end, provisional=True)
        if same_postclose(prior, result) and same_exchange_history(state):
            # 披露/份额没变，只是 build_id、built_at、generated_at、fetched_at 变了：不写文件、不提交、不触发部署。
            summary(f'盘后初值无实质变化，跳过重复提交 · {end} · {result.get("stage")}')
            if not result.get('official', {}).get('complete'):
                summary(f"::warning::交易所披露未齐 · {end} 仅 {result['official']['coverage']}/15 · 仍为已发布的部分披露，等待下一窗口")
            if not result['position'].get('pulse5', {}).get('complete'):
                raise RuntimeError('盘后分时缺档，已保留日线，等待重试')
            verify(ETF, provisional=True)
            return
        write_json(public_postclose, result)
        files = [public_postclose, save_etf_history(state)]
        try:
            from v2_intraday_baseline import build
            baseline = build()
            if baseline.get('complete') and baseline['as_of_date'] == end:
                public_baseline = {k: v for k, v in baseline.items()
                                   if k not in {'raw_dir', 'errors', 'crosschecks'}}
                output = state / 'intraday-baseline15.json'
                write_json(output, public_baseline)
                files.append(output)
        except Exception as exc:
            summary(f'15 分钟基线刷新失败，沿用已核验基线 · {exc}')
        publish(files, ETF, f'Update provisional ETF data for {end}')
        verify(ETF, provisional=True)
        if not result.get('official',{}).get('complete'):
            summary(f"::warning::交易所披露未齐 · {end} 仅 {result['official']['coverage']}/15 · 仅发布部分披露，后续重试")
        if not result['position'].get('pulse5',{}).get('complete'):
            raise RuntimeError('盘后分时缺档，已保留日线，等待重试')
        return

    if end < official['business_date'] or (end == official['business_date'] and not rebuild
            and matches_release(official)
            and official.get('pulse5_date') == end
            and matches_response(read(web(ETF) / 'data/latest.json').get('response'),end)
            and matches_position(read(web(ETF) / 'data/latest.json').get('position') or {}, end)
            and pulse_ready(read(web(ETF) / 'data/latest.json').get('position') or {}, end)):
        summary(f'ETF 正式区已覆盖 {end}')
        return
    run(ETF, 'update.py', '--phase', 'final', '--end', end)
    analysis, _ = latest()
    if analysis['end'] != end:
        raise RuntimeError('ETF 正式构建业务日偏离已确认交易日')
    position_summary(analysis, end)
    published=read(web(ETF) / 'data/latest.json')
    if (not matches_release(release(ETF)) or published['position'] != analysis['position']
            or published.get('response')!=analysis['response']):
        raise RuntimeError('持仓结果与正式回执或网页快照不一致，阻止发布')
    files = release_files(ETF) + [save_etf_history(state)]
    if supersede_previous(analysis):
        shutil.copyfile(POSTCLOSE, public_postclose)
        files.append(public_postclose)
    publish(files, ETF, f'Update verified ETF data for {end}')
    verify(ETF)
    if public_postclose in files:
        verify(ETF, provisional=True)
    if not pulse_ready(analysis['position'], end):
        raise RuntimeError('正式日线已核验，分时缺档，等待补采')


def intraday_target(at):
    return '14:35' if at.strftime('%H:%M') >= '14:36' else '14:15'


def intraday_ready(record, baseline, today, target):
    signal = record.get('position_signal') or {}
    pulse = signal.get('pulse5') or {}
    return (record.get('business_date') == today and record.get('freshness') == 'fresh'
            and not record.get('out_of_session') and record.get('coverage', {}).get('core_received') == 15
            and signal.get('complete') and signal.get('date') == today
            and pulse.get('complete') and pulse.get('coverage') == 15 and pulse.get('date') == today
            and (pulse.get('through') or '') >= target and pulse.get('base_date') == baseline['date']
            and signal.get('position_version') == baseline['version'] and signal.get('base_date') == baseline['date']
            and signal.get('all_hits') is not None and signal.get('multiple') == baseline['rule']['multiple']
            and all((signal.get('comparisons') or {}).get(k, {}).get('multiple') == float(k)
                    and signal['comparisons'][k].get('all_hits') is not None for k in baseline['comparisons']))


def etf_intraday(state, today):
    from intraday import LATEST_FILE, session_state
    from v2_common import write_json

    current = datetime.now(CHINA)
    if session_state(current) != 'open' or current.strftime('%H:%M') < '14:16':
        summary('实际运行时间不在盘中留档窗口，跳过采集')
        return
    output = state / 'intraday-latest.json'
    baseline = read(web(ETF) / 'data/latest.json').get('position') or {}
    receipt = release(ETF)
    if (not matches_release(receipt) or not matches_position(baseline, receipt['business_date'])
            or not matches_response(read(web(ETF) / 'data/latest.json').get('response'),receipt['business_date'])):
        raise RuntimeError('盘中基准与当前正式模型不一致，暂停使用旧门槛')
    saved = read(output) if output.exists() else {}
    target = intraday_target(current)
    if intraday_ready(saved, baseline, today, target):
        summary(f'已有 {today} 截至 {target} 的完整盘中留档')
        return
    # Do not hydrate the older public snapshot for this one-shot collector.
    LATEST_FILE.unlink(missing_ok=True)
    run(ETF, 'intraday.py', '--platform-tick')
    if not LATEST_FILE.exists():
        summary('实际采集已离开连续竞价，跳过盘中留档')
        return
    record = read(LATEST_FILE)
    if record['business_date'] != today:
        summary('供应商快照未进入当天交易日，跳过盘中留档')
        return
    if record['freshness'] != 'fresh' or record['out_of_session']:
        raise RuntimeError('交易时段内盘中快照未通过鲜度检查')
    from v2_position import intraday_signal
    signal = intraday_signal(baseline, record)
    signal['position_version'] = baseline['version']
    from v2_pulse5 import live
    pulse = live(baseline,today) if signal.get('complete') else dict(date=today,through=None,complete=False,version=baseline['version'])
    signal['pulse5'] = pulse
    summary(f"五分钟脉冲截至 {pulse['through']} · "+(
        '、'.join(pulse['hits']) or '未达标' if pulse['complete'] else '数据待补'))
    record['position_signal'] = signal
    summary('盘中观察 · '+signal['note'])
    if not intraday_ready(record, baseline, today, target):
        raise RuntimeError(f'{today} {target} 行情或五分钟数据未齐，保留上次完整快照，等待补采')
    write_json(output, record)
    summary(f'盘中留档 {today} · {record["level"]} · 核心覆盖 {record["coverage"]["core_received"]}/15')
    live_path = web(ETF) / 'data/intraday/pulse5.json'
    write_json(live_path,pulse)
    try:
        publish([output,live_path], ETF, f'Archive ETF snapshot for {today} through {pulse["through"]}')
    except RuntimeError:
        # A competing publisher may have completed this slot during collection.
        latest = json.loads(git('show', 'origin/main:' + output.relative_to(REPO).as_posix()))
        if not intraday_ready(latest, baseline, today, target):
            raise
        summary(f'另一采集端已完成 {today} {target}，保留其快照')


def release_files(name):
    target = web(name) / 'data/release.json'
    paths = set(read(target)['files']) | {target.relative_to(REPO).as_posix()}
    if name == FUND:
        paths.add('assets/site-defaults.js')
    return [REPO / p for p in sorted(paths)]


def probe():
    from v2_exchange import fetch as exchange
    import v2_sources

    sys.path.insert(0, str(app(FUND)))
    from v3_sources import catalogue, get_nav, holdings
    from v3_common import periods

    current = datetime.now(CHINA).date()
    end = day_from_indices(current - timedelta(days=1))
    for code in ('510300', '159919'):
        result = exchange(code, end)
        if result.get('error') or not result.get('latest_available'):
            raise RuntimeError(f'交易所 {code}: {result.get("error")}')
        summary(f'交易所 {code} 可达 · {result["latest_available"]}')
    lookup = v2_sources.catalogue()
    if not lookup['complete']:
        raise RuntimeError(f'新浪 ETF 目录未完成: {lookup["errors"]}')
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        funds, _ = catalogue(folder)
        _, _, nav = get_nav('001170', end, folder)
        if nav.get('error'):
            raise RuntimeError(f'东方财富净值: {nav["error"]}')
        report = holdings('300502', periods(end)[0], folder)
        summary(f'数据源预检通过 · ETF 目录 {len(lookup["items"])} · 基金目录 {len(funds)} · 持仓披露 {report["count"]} · 净值 {nav["last"]}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('task', choices=('etf-final', 'etf-close', 'etf-intraday', 'fund', 'probe', 'verify'))
    parser.add_argument('--rebuild', action='store_true', help='重建已发布的同日正式数据')
    args = parser.parse_args()
    sys.path.insert(0, str(app(ETF)))
    os.chdir(REPO)
    if args.task == 'probe':
        probe()
        return
    if args.task == 'verify':
        verify(ETF)
        verify(ETF, provisional=True)
        verify(FUND)
        return
    current = datetime.now(CHINA)
    today = current.date()
    if args.task == 'etf-intraday':
        etf_intraday(seed_etf(), today.isoformat())
        return
    late_retry = args.task == 'etf-close' and current.hour < 4
    if args.task == 'etf-close' and not late_retry and (current.hour, current.minute) < (15, 15):
        summary('尚未到收盘后，跳过盘后初值')
        return
    after_close = (current.hour, current.minute) >= (15, 15)
    cutoff = today if args.task == 'etf-close' or (args.task == 'fund' and after_close) else today - timedelta(days=1)
    if late_retry:
        cutoff = today - timedelta(days=1)
    end = day_from_indices(cutoff)
    summary(f'{args.task} · 行情确认的业务日 {end} · 北京时间 {current:%F %R}')
    if args.task == 'etf-close' and end != cutoff.isoformat():
        summary('行情未提供当天完整日线，等待下一轮')
        return
    if args.task.startswith('etf-'):
        etf_work(args.task, end, seed_etf(), args.rebuild)
        return
    prior = release(FUND)['business_date']
    status_path = web(FUND) / 'data/status.json'
    if end < prior or (end == prior and not args.rebuild):
        summary(f'双龙已覆盖 {end}')
        write_status(FUND, 'current', prior, end)
        publish([status_path], FUND, f'Update fund status for {end}', strict=False)
        return
    result = run(FUND, 'update.py', '--end', end, '--publish', check=False)
    if result.returncode:
        output = result.stdout or ''
        if '同日净值覆盖' in output:
            summary(f'双龙 {end} 净值未齐，保留 {prior} 快照')
            write_status(FUND, 'source_pending', prior, end, '同日净值覆盖不足')
            publish([status_path], FUND, f'Mark fund source pending for {end}', strict=False)
            verify(FUND)
            return
        write_status(FUND, 'failed', prior, end, output[-2000:])
        publish([status_path], FUND, f'Mark fund update failed for {end}', strict=False)
        raise RuntimeError(f'双龙更新失败：{output[-1000:]}')
    if release(FUND)['business_date'] != end:
        write_status(FUND, 'failed', prior, end, '构建业务日偏离已确认交易日')
        publish([status_path], FUND, f'Mark fund update failed for {end}', strict=False)
        raise RuntimeError('双龙正式构建业务日偏离已确认交易日')
    write_status(FUND, 'current', end, end)
    publish([*release_files(FUND), status_path], FUND, f'Update verified fund dragon data for {end}')
    verify(FUND)


if __name__ == '__main__':
    main()
