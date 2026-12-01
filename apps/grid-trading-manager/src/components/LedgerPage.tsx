import { useState } from 'react';
import { ActivityRecord, RecordRef } from '../engine/activity';
import { roundQty } from '../engine/journal';
import { Variety } from '../engine/types';
import { fmtQty } from './ui';

export function LedgerList({ records, onUndo }: { records: ActivityRecord[]; onUndo?: (record: RecordRef) => void }) {
  if (!records.length) return <p className="app-empty muted">暂无交易流水</p>;
  return (
    <ul className="app-ledger-list">
      {records.map(({ varietyId, name, level, index, entry, latest }) => {
        const side = entry.field === 'buyQty' ? '买入' : '卖出';
        const action = entry.revert ? '撤销' + side : entry.op === 'add' ? side : '修正累计' + side;
        const amount = entry.op === 'add' && !entry.revert
          ? fmtQty(roundQty(entry.to - entry.from)) + ' 份'
          : fmtQty(entry.from) + ' → ' + fmtQty(entry.to) + ' 份';
        return (
          <li className="app-ledger-row" key={varietyId + ':' + index}>
            <div className="app-avatar" data-tone={entry.revert ? 'revert' : entry.field} aria-hidden="true">{entry.revert ? '撤' : side[0]}</div>
            <div className="app-ledger-title"><b>{name}</b><span className="muted small">{level}</span></div>
            <div className="app-ledger-values num"><strong>{action} {amount}</strong><span className="muted small">{new Date(entry.ts).toLocaleString('zh-CN', { hour12: false })}</span></div>
            {onUndo && latest && !entry.revert && <button className="app-text-btn ledger-undo" type="button" onClick={() => onUndo({ varietyId, index, entry })}>撤销本笔</button>}
          </li>
        );
      })}
    </ul>
  );
}

export default function LedgerPage({ varieties, records, varietyId, onFilter, onUndo }: {
  varieties: Variety[];
  records: ActivityRecord[];
  varietyId: string;
  onFilter: (id: string) => void;
  onUndo: (record: RecordRef) => void;
}) {
  const [limit, setLimit] = useState(60);
  const filtered = varietyId ? records.filter(record => record.varietyId === varietyId) : records;
  return (
    <section className="page app-page">
      <header className="app-section-head">
        <h2>交易流水</h2>
        <label className="ledger-filter">标的<select className="input" value={varietyId} onChange={event => { setLimit(60); onFilter(event.target.value); }}>
          <option value="">全部标的</option>
          {varieties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      </header>
      <LedgerList records={filtered.slice(0, limit)} onUndo={onUndo} />
      {filtered.length > limit && <button className="btn load-ledger" type="button" onClick={() => setLimit(amount => amount + 60)}>加载更多流水</button>}
    </section>
  );
}
