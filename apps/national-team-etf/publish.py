"""Stage and deploy one verified ETF release, with versioned source and documentation."""
from __future__ import annotations
import argparse
import hashlib
from pathlib import Path
import os
import shutil
import subprocess
import sys
import pipeline
from v2_common import ROOT,DATA,read_json,write_json,now,digest
from v2_release import assess

REPO=Path(os.environ.get('GJD_SITE_REPO',ROOT.parents[1] if (ROOT.parents[1]/'.git').exists() else 'D:/code_all'))
DEST=REPO/'tools/national-team-etf'
SOURCE=REPO/'apps/national-team-etf'
MODULES=['cfg.py','v2_common.py','v2_sources.py','v2_engine.py','v2_exchange.py','v2_tracking.py','v2_inventory.py','v2_position.py',
    'v2_intraday_baseline.py','v2_pulse5.py','v2_response.py',
    'v2_stages.py','v2_release.py','v2_report.py','collect_data.py','pipeline.py','validate_v2.py','publish.py',
    'update.py','serve_preview.py','compat_v2.py','monitor.py','intraday.py',
    'postclose.py','morning_review.py','weekly_report.py','scheduler.py']
DOCUMENTS=['国家队ETF数据研究方法_口径与坑.md','国家队追踪_经验库.md','国家队追踪_v2_改版与验证.md',
    '持续追踪实施说明.md','存量刻度说明.md']


def content_hash(path):
    data=path.read_bytes()
    if path.suffix!='.gz':data=data.replace(b'\r\n',b'\n')
    return hashlib.sha256(data).hexdigest()


def copy(source,target):
    target.parent.mkdir(parents=True,exist_ok=True)
    if source.resolve()!=target.resolve():shutil.copyfile(source,target)
    return str(target.relative_to(REPO)).replace('\\','/')


def stage():
    a,path=pipeline.latest()
    gate=assess(a);write_json(path/'release_gate.json',gate)
    if not gate['passed']:raise RuntimeError('正式发布检查失败: '+str(gate['problems']))
    acceptance=read_json(path/'acceptance.json')
    if not acceptance or acceptance.get('build_id')!=a['build_id'] or not acceptance.get('passed'):
        raise RuntimeError('缺少当前构建通过的独立验收，请先运行 validate_v2.py')
    # Recheck every immutable raw input at publication time, not whichever raw pointer is latest.
    manifest,_=pipeline.load_snapshot(a['raw_manifest'])
    bm=read_json(path/'manifest.json')
    if digest(manifest)!=bm['raw_manifest_hash']:raise RuntimeError('原始输入批次与构建不符')
    current_hash=digest({p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in pipeline.code_files()})
    if current_hash!=bm['code_hash']:raise RuntimeError('计算或页面代码已修改，请重新构建并验收')
    if digest(read_json(ROOT/'config/inventory.json'))!=digest(read_json(path/'configuration.json').get('inventory')):
        raise RuntimeError('存量基准已修改，请重新构建并验收')
    if digest(read_json(ROOT/'config/position.json'))!=digest(read_json(path/'configuration.json').get('position')):
        raise RuntimeError('历史持有人口径已修改，请重新构建并验收')
    from v2_pulse5 import HISTORY, load_batch
    if digest(read_json(ROOT/'config/response-history.json'))!=digest(read_json(path/'configuration.json').get('response_history')):
        raise ValueError('承接效率历史在构建后变动')
    pulse=a['position']['pulse5']
    if digest(load_batch(a['raw_run']))!=pulse['source_hash']:
        raise RuntimeError('五分钟输入摘要不符')
    files=[]
    for src,dst in [('report.html','index.html'),('cycle.html','cycle.html'),('segments.html','segments.html')]:
        page=(path/src).read_text(encoding='utf8')
        if f'content="{a["build_id"]}"' not in page:raise RuntimeError('页面构建号不同: '+src)
        files.append(copy(path/src,DEST/dst))
    files.append(copy(path/'official_flow.csv',DEST/'data/official_flow.csv'))
    files.append(copy(path/'inventory.csv',DEST/'data/inventory.csv'))
    files.append(copy(path/'position.csv',DEST/'data/position.csv'))
    files.append(copy(ROOT/'config/position.json',DEST/'data/position-reference.json'))
    # The auxiliary ETF workflow publishes its own data independently.
    inventory={k:v for k,v in a['inventory'].items() if k not in {'series','history','components','provenance'}}
    public=dict(version=a['version'],build_id=a['build_id'],business_date=a['end'],built_at=a['built_at'],
        data_stage=a['exchange']['stage'],core_members=a['pools']['core15']['members'],
        latest=a['exchange']['latest'],w5=a['exchange']['w5'],unit='亿元；份额为原生份额',
        valuation=a['exchange']['valuation'],identity='当日买卖主体未确认',inventory=inventory,position=a['position'],response=a['response'],
        source_urls={c:x['url'] for c,x in a['exchange']['instruments'].items()})
    write_json(DEST/'data/latest.json',public);files.append('tools/national-team-etf/data/latest.json')
    # 盘中采集器快照：低频随正式发布同步。实时行情由页面 JSONP 直连供应商，
    # 不产生每分钟 Git 提交或完整部署；此处只提供规则结论与事件摘要。
    live=read_json(DATA.parent/'intraday'/'latest.json') or dict(
        status='unavailable',level='L0',event_summary=dict(active=0,total=0),
        identity='I0 当日买卖主体未确认',
        note='盘中采集器尚未产出快照；不代表没有托底，也不代表行情正常')
    write_json(DEST/'data/intraday/latest.json',live)
    files.append('tools/national-team-etf/data/intraday/latest.json')
    # 15分钟基线：只同步同段中位数与上日值，供分段活跃度子页计算倍数。
    # 不公开逐日原始5分钟K、本地路径与错误详情；缺基线时下发显式占位，不伪造。
    bl=read_json(DATA.parent/'intraday'/'baseline15.json') or {}
    per_code={}
    for code,item in (bl.get('per_code') or {}).items():
        slots={k:{kk:v.get(kk) for kk in ('median','n','prev','prev_date')}
               for k,v in (item.get('slots') or {}).items()}
        per_code[code]=dict(days=item.get('days'),first=item.get('first'),last=item.get('last'),slots=slots)
    baseline=dict(as_of_date=bl.get('as_of_date'),complete=bool(bl.get('complete')),
                  complete_days=bl.get('complete_days') or [],generated_at=bl.get('generated_at'),
                  source=bl.get('source'),coverage=bl.get('coverage') or {},
                  requested=bl.get('requested'),received=bl.get('received'),
                  per_code=per_code,note=bl.get('note'))
    if not baseline['as_of_date']:
        baseline.update(complete=False,note='尚无已同步的15分钟基线；不代表没有交易，缺口不补0')
    write_json(DEST/'data/intraday/baseline15.json',baseline)
    files.append('tools/national-team-etf/data/intraday/baseline15.json')
    # 盘后初值摘要：只同步结论字段，不公开逐只原始响应与本地路径。
    # 低频随正式发布；当日 16:30/19:00/21:30 的本地初值仍须等次晨复核，绝不覆盖生产页。
    pcf = read_json(DATA.parent/'intraday'/'postclose.json') or {}
    pc = {k: pcf.get(k) for k in ('generated_at','business_date','disclosure_stage',
                                 'pending_review','coverage','expected','complete',
                                 'complete_total_policy','note','next_step','retries_exhausted')}
    if not pc.get('business_date'):
        pc = dict(business_date=None, disclosure_stage='尚无盘后初值',
                  pending_review=True, coverage=0, expected=15, complete=False,
                  note='尚无已同步的盘后初值；不代表没有数据更新，也不代表数据已齐全')
    write_json(DEST/'data/intraday/postclose.json', pc)
    files.append('tools/national-team-etf/data/intraday/postclose.json')
    for name in MODULES+['README.md','README_v2.md','卖出侧观测手册.md','AGENTS.md']:
        files.append(copy(ROOT/name,SOURCE/name))
    for sub in ['config','tests','market_flow']:
        for file in (ROOT/sub).rglob('*'):
            if file.is_file() and '__pycache__' not in file.parts and file.suffix in {'.py','.json','.gz','.cjs','.txt','.md'}:
                files.append(copy(file,SOURCE/file.relative_to(ROOT)))
    for name in DOCUMENTS:
        original=ROOT/'docs'/name if (ROOT/'docs'/name).exists() else ROOT.parent/name
        target=SOURCE/'docs'/name
        files.append(copy(original,target))
        content=target.read_text(encoding='utf8').replace('(gjd_research/README.md)','(../README.md)')
        content=content.replace('(gjd_audit_20261113/国家队追踪_现有版本审查报告.md)','(audits/国家队追踪_现有版本审查报告.md)')
        content=content.replace('(gjd_audit_20261114/正式ETF份额复核_20261113.md)','(audits/正式ETF份额复核_20261113.md)')
        target.write_text(content,encoding='utf8')
    for folder,name in [('gjd_audit_20261113','国家队追踪_现有版本审查报告.md'),('gjd_audit_20261114','正式ETF份额复核_20261113.md')]:
        original=ROOT.parent/folder/name
        if not original.exists():original=ROOT/'docs/audits'/name
        files.append(copy(original,SOURCE/'docs/audits'/name))
    write_json(SOURCE/'release.json',dict(build_id=a['build_id'],business_date=a['end'],version=a['version'],
        code_hash=bm['code_hash'],configuration_hash=bm['configuration_hash'],raw_manifest_hash=bm['raw_manifest_hash']))
    files.append('apps/national-team-etf/release.json')
    (SOURCE/'.gitignore').write_text('data/\noutput/\n__pycache__/\n*.pyc\n',encoding='utf8')
    files.append('apps/national-team-etf/.gitignore')
    files.append(copy(ROOT/'tests/site_release.test.cjs',REPO/'tests/nationalTeamEtf.test.cjs'))
    receipt=dict(build_id=a['build_id'],business_date=a['end'],version=a['version'],checked_at=now(),
        pulse5_date=a['end'] if pulse['complete'] else None,pulse5_gaps=pulse['gaps'],
        response_date=a['response']['date'],response_version=a['response']['version'],
        position_date=a['position']['date'],position_version=a['position']['version'],
        official_net_yi=a['exchange']['latest']['net_estimate'],official_net5_yi=a['exchange']['w5']['net_estimate'],
        checks=len(acceptance['checks']),hash_format='sha256; UTF-8 text CRLF normalized to LF; gzip raw bytes',
        files={f:content_hash(REPO/f) for f in sorted(set(files))})
    write_json(DEST/'data/release.json',receipt);files.append('tools/national-team-etf/data/release.json')
    print('已准备本地发布文件',a['build_id'],'白名单',len(files),'个文件',flush=True)
    write_json(HISTORY,dict(rule=pulse['rule'],days=pulse['days'],tencent5=pulse.get('tencent5',{})))
    return a,sorted(set(files))


def deploy(files,message=None):
    def git(*args):
        # 全局 git 配置的 7897 已失效；本机会话的 HTTPS_PROXY 是 7890。
        # 优先使用显式 GJD_GIT_PROXY，其次会话代理；都没有才退回直连。
        proxy=(os.environ.get('GJD_GIT_PROXY') or os.environ.get('HTTPS_PROXY')
               or os.environ.get('https_proxy') or os.environ.get('HTTP_PROXY') or '')
        cfg=(['-c','http.proxy='+proxy,'-c','https.proxy='+proxy] if proxy
             else ['-c','http.proxy=','-c','https.proxy='])
        cmd=['git',*cfg,'-c','core.quotepath=false',*args]
        r=subprocess.run(cmd,cwd=REPO,text=True,encoding='utf8',capture_output=True)
        if r.returncode:raise RuntimeError(r.stderr or r.stdout)
        return r.stdout.strip()
    staged=git('diff','--cached','--name-only').splitlines()
    if any(x not in files for x in staged):raise RuntimeError('暂存区有其他工作，保留原样，未发布')
    git('fetch','origin','main')
    if git('rev-list','--count','origin/main..HEAD')!='0':raise RuntimeError('本地有其他未推送提交，未一起推送')
    if git('rev-list','--count','HEAD..origin/main')!='0':
        git('merge','--ff-only','origin/main')
    git('add','--',*files)
    if git('diff','--cached','--name-only'):
        git('commit','-m',message or 'Improve ETF tracking with official share history and verified releases')
        branch=git('rev-parse','--abbrev-ref','HEAD')
        git('push','origin','main' if branch=='main' else 'HEAD:main')
        print('已推送项目白名单；继续核对Vercel Ready及线上构建号',git('rev-parse','HEAD'),flush=True)


def deploy_postclose(summary):
    """独立发布盘后初值：只推一个 JSON，不进入正式区、不改 release 回执。

    盘后初值与次日权威份额是两种口径；这里刻意不让它走 stage()，
    避免把未复核的份额混进正式发布链路。
    """
    if not summary or not summary.get('business_date'):
        raise RuntimeError('盘后初值缺少业务日，拒绝发布')
    if summary.get('stage') not in ('postclose_provisional','postclose_evening','postclose_partial'):
        raise RuntimeError('盘后快照阶段标识不正确，拒绝发布')
    target=DEST/'data/postclose'/'latest.json'
    write_json(target,summary)
    rel=str(target.relative_to(REPO)).replace('\\','/')
    deploy([rel],message='Publish provisional post-close snapshot for %s (not authoritative)'%summary['business_date'])
    return rel


def main():
    p=argparse.ArgumentParser();p.add_argument('--deploy',action='store_true');a=p.parse_args()
    _,files=stage()
    subprocess.run(['node','--test','tests/nationalTeamEtf.test.cjs'],cwd=REPO,check=True)
    if a.deploy:deploy(files)


if __name__=='__main__':main()
