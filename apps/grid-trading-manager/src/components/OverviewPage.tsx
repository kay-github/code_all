import { useMemo, useState } from 'react';
import { ActivityRecord } from '../engine/activity';
import { AppData, Variety } from '../engine/types';
import { computePortfolio, computeSummary, expandRows, orphanJournalIds } from '../engine/engine';
import { fmtMoney, fmtPct, fmtScaled, QTY_SCALE } from '../engine/money';
import { validateVarietyBase } from '../engine/validation';
import { LedgerList } from './LedgerPage';
import { Dialog, Sheet } from './ui';

interface Props {
  data: AppData;
  records: ActivityRecord[];
  onOpen: (id: string) => void;
  onRecord: (id: string) => void;
  onOpenLedger: () => void;
  onCreate: () => void;
}

export default function OverviewPage({ data, records, onOpen, onRecord, onOpenLedger, onCreate }: Props) {
  const cards = useMemo(() => data.varieties.map(variety => ({
    variety,
    remaining: computeSummary(expandRows(variety)).totalRemainingQ4,
    orphanCount: orphanJournalIds(variety).length,
  })), [data]);
  const portfolio = useMemo(() => computePortfolio(data.varieties), [data]);

  return (
    <main className="page app-page">
      <header className="app-section-head"><h2>我的标的</h2></header>
      {cards.length ? <div className="app-assets">
        {cards.map(({ variety, remaining, orphanCount }) => (
          <article className="app-asset" key={variety.id}>
            <button className="app-asset-open" type="button" onClick={() => onOpen(variety.id)} aria-label={'查看' + variety.name + '档位'}>
              <span className="app-avatar" aria-hidden="true">{Array.from(variety.name)[0]}</span>
              <span className="app-asset-name"><strong>{variety.name}</strong><span className="small muted">
                {[variety.code, '步长 ' + fmtPct(Math.round(variety.gridStep * 10000))].filter(Boolean).join(' · ')}
              </span></span>
              <span className="app-asset-price num"><strong>{variety.lastPrice == null ? '—' : variety.lastPrice.toFixed(4)}</strong><span className="muted small">
                {variety.lastPriceAt ? new Date(variety.lastPriceAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '参考价'}
              </span></span>
              <span className="app-chevron" aria-hidden="true">›</span>
            </button>
            <div className="app-asset-foot">
              <div className="small muted">账本剩余 <b className="num">{fmtScaled(remaining, QTY_SCALE, 4)}</b> 份
                {orphanCount > 0 && <span className="app-note"> · {orphanCount} 条未对应档位</span>}
              </div>
              <button className="app-text-btn" type="button" aria-label={'记' + variety.name + '成交'} onClick={() => onRecord(variety.id)}>＋ 记成交</button>
            </div>
          </article>
        ))}
      </div> : <div className="app-empty"><p>暂无标的</p><button className="btn btn-primary" type="button" onClick={onCreate}>新增标的</button></div>}

      <div className="app-section-head upcoming"><h2>最近记录</h2><button className="app-text-btn" type="button" onClick={onOpenLedger}>全部流水 ›</button></div>
      <LedgerList records={records.slice(0, 3)} />

      {cards.length > 0 && <details className="app-disclosure">
        <summary>组合复盘</summary>
        <div className="app-disclosure-body">
          <span className="muted small">按网格价差测算</span>
          <div className="summary-big">{portfolio.totalProfitH8 === null ? '—' : '¥' + fmtMoney(portfolio.totalProfitH8)}</div>
          <div className="chips">
            <span className="chip">计划买入 {portfolio.totalBuyH8 === null ? '—' : '¥' + fmtMoney(portfolio.totalBuyH8)}</span>
            <span className="chip">测算收益率 {portfolio.profitRate === null ? '—' : (portfolio.profitRate * 100).toFixed(2) + '%'}</span>
            <span className="chip">已设基准价 {portfolio.withBase}/{portfolio.count}</span>
          </div>
          <p className="muted small">使用计划买卖价与登记数量，未计交易费用。</p>
        </div>
      </details>}
    </main>
  );
}

export function VarietyManagement({ varieties, onCreate, onConfig, onDuplicate, onDelete }: {
  varieties: Variety[];
  onCreate: () => void;
  onConfig: (id: string) => void;
  onDuplicate: (id: string, includeRecords: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const [menuId, setMenuId] = useState('');
  const [deleteId, setDeleteId] = useState('');
  const [deleteInput, setDeleteInput] = useState('');
  const menu = varieties.find(item => item.id === menuId);
  const deleting = varieties.find(item => item.id === deleteId);

  return (
    <>
      <div className="cell-list">
        <button className="cell" type="button" onClick={onCreate}><span className="cell-label">＋ 新增标的</span></button>
        {varieties.map(item => <button className="cell" key={item.id} type="button" onClick={() => setMenuId(item.id)}>
          <span className="cell-label">{item.name}</span><span className="cell-value muted">{item.code}</span><span aria-hidden="true">›</span>
        </button>)}
      </div>
      {menu && <Sheet title={menu.name} onClose={() => setMenuId('')}>
        <div className="action-list">
          <button className="action-item" type="button" onClick={() => { setMenuId(''); onConfig(menu.id); }}>网格参数与行情来源</button>
          <button className="action-item" type="button" onClick={() => { onDuplicate(menu.id, false); setMenuId(''); }}>复制网格方案</button>
          <details className="app-disclosure">
            <summary>备份与删除</summary>
            <div className="app-disclosure-body action-list">
              <button className="action-item" type="button" onClick={() => { onDuplicate(menu.id, true); setMenuId(''); }}>复制标的及全部流水</button>
              <button className="action-item danger" type="button" onClick={() => { setDeleteId(menu.id); setDeleteInput(''); setMenuId(''); }}>删除标的</button>
            </div>
          </details>
        </div>
      </Sheet>}
      {deleting && <Dialog title="删除标的" onClose={() => setDeleteId('')}>
        <h3>删除标的</h3>
        <p>将删除「{deleting.name}」的网格配置、账本和流水。</p>
        <label>输入标的名称确认<input className="input" value={deleteInput} onChange={event => setDeleteInput(event.target.value)} /></label>
        <div className="sheet-actions">
          <button className="btn" type="button" onClick={() => setDeleteId('')}>取消</button>
          <button className="btn btn-danger" type="button" disabled={deleteInput !== deleting.name}
            onClick={() => { onDelete(deleting.id); setDeleteId(''); }}>确认删除</button>
        </div>
      </Dialog>}
    </>
  );
}
export function CreateSheet({ existingNames, onCancel, onSubmit }: {
  existingNames: string[];
  onCancel: () => void;
  onSubmit: (form: { name: string; code: string; basePrice: number | null; gridStep: number }) => void;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [base, setBase] = useState('');
  const [step, setStep] = useState('2');
  const [errors, setErrors] = useState<string[]>([]);

  const submit = () => {
    const baseNum = base.trim() === '' ? null : Number(base);
    const stepNum = Number(step) / 100;
    const errs = validateVarietyBase({ name, code, basePrice: baseNum, gridStep: stepNum, existingNames });
    if (errs.length > 0) { setErrors(errs); return; }
    onSubmit({ name, code, basePrice: baseNum, gridStep: stepNum });
  };

  return (
    <Sheet title="新建品种" onClose={onCancel}>
      <div className="field-list">
        <label className="field">
          <span>品种名称 *</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：创业板ETF" autoFocus />
        </label>
        <label className="field">
          <span>标的代码</span>
          <input className="input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" placeholder="如：159915（选填）" />
        </label>
        <label className="field">
          <span>基准价（选填）</span>
          <input className="input" value={base} onChange={(e) => setBase(e.target.value)} inputMode="decimal" placeholder="留空表示暂不设置" />
        </label>
        <label className="field">
          <span>网格步长 % *</span>
          <input className="input" value={step} onChange={(e) => setStep(e.target.value)} inputMode="decimal" />
        </label>
      </div>
      {errors.length > 0 && <ul className="error-list">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      <p className="muted small">创建后将进入网格配置页设置小/中/大网结构。</p>
      <div className="sheet-actions">
        <button className="btn" onClick={onCancel}>取消</button>
        <button className="btn btn-primary" onClick={submit}>创建</button>
      </div>
    </Sheet>
  );
}
