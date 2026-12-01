import { useMemo, useState } from 'react';
import { levelLabel } from '../engine/activity';
import { expandRows } from '../engine/engine';
import { buildTriggerDeltas, roundQty, triggerKey } from '../engine/journal';
import { fmtScaled, PRICE_SCALE } from '../engine/money';
import { LedgerEntry, Variety } from '../engine/types';
import { fmtQty, Sheet } from './ui';

export interface TradeTarget {
  varietyId: string;
  rowId?: string;
}

interface Props {
  varieties: Variety[];
  target: TradeTarget;
  onSave: (variety: Variety, rowId: string, field: LedgerEntry['field'], delta: number) => void;
  onClose: () => void;
}

export default function RecordTradeSheet({ varieties, target, onSave, onClose }: Props) {
  const [varietyId, setVarietyId] = useState(target.varietyId);
  const [rowId, setRowId] = useState(target.rowId ?? '');
  const [field, setField] = useState<LedgerEntry['field'] | ''>('');
  const [quantity, setQuantity] = useState('');
  const variety = varieties.find(item => item.id === varietyId);
  const rows = useMemo(() => variety ? expandRows(variety) : [], [variety]);
  const deltas = useMemo(() => variety ? buildTriggerDeltas(variety) : new Map<string, number>(), [variety]);
  const row = rows.find(item => item.rowId === rowId);
  const draft = quantity.trim();
  const delta = /^\d+(\.\d{1,4})?$/.test(draft) ? Number(draft) : 0;
  const current = row && field ? (variety?.journal[rowId]?.[field] ?? 0) : 0;
  const valid = Number.isSafeInteger(Math.round((current + delta) * 10000)) && delta > 0;
  const next = valid ? roundQty(current + delta) : current;
  const prior = row && field ? deltas.get(triggerKey(rowId, field)) : undefined;
  const sellBeyondBuy = row && field === 'sellQty' && valid && next > (variety?.journal[rowId]?.buyQty ?? 0);
  const price = row && field ? fmtScaled(field === 'buyQty' ? row.buyU4 : row.sellU4, PRICE_SCALE, 4) : null;

  return (
    <Sheet title="记成交" onClose={onClose} manageFocus>
      <form className="record-form" onSubmit={event => {
        event.preventDefault();
        if (variety && row && field && valid) onSave(variety, rowId, field, delta);
      }}>
        <div className="record-fields">
          <label>标的<select className="input" value={varietyId} onChange={event => {
            setVarietyId(event.target.value);
            setRowId('');
            setField('');
            setQuantity('');
          }}>
            <option value="">请选择标的</option>
            {varieties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>网与档位<select className="input" value={rowId} onChange={event => {
            setRowId(event.target.value);
            setQuantity('');
          }}>
            <option value="">请选择网与档位</option>
            {variety && rows.map(item => <option key={item.rowId} value={item.rowId}>{levelLabel(variety, item.rowId)}</option>)}
          </select></label>
        </div>
        <fieldset className="record-direction">
          <legend>成交方向</legend>
          <div className="record-segment">
            <label><input type="radio" name="trade-direction" checked={field === 'buyQty'} onChange={() => setField('buyQty')} /><span>买入</span></label>
            <label><input type="radio" name="trade-direction" checked={field === 'sellQty'} onChange={() => setField('sellQty')} /><span>卖出</span></label>
          </div>
        </fieldset>
        <label>本次成交数量（份）
          <input className="input" inputMode="decimal" value={quantity} onChange={event => setQuantity(event.target.value)} />
        </label>
        {prior !== undefined && <button className="app-text-btn" type="button" onClick={() => setQuantity(fmtQty(prior))}>填上次量 {fmtQty(prior)} 份</button>}
        {draft && !valid && <p className="record-warning" role="alert">请输入大于 0 的数量，最多 4 位小数。</p>}
        {row && field && <p className="muted small" aria-live="polite">
          计划价 {price ?? '—'}{valid ? ' · 累计 ' + fmtQty(current) + ' → ' + fmtQty(next) + ' 份' : ''}
        </p>}
        {sellBeyondBuy && <p className="record-warning" role="alert">保存后本档累计卖出会超过买入。</p>}
        <button className="btn btn-primary record-save" type="submit" disabled={!variety || !row || !field || !valid}>
          {sellBeyondBuy ? '确认保存这笔卖出' : '保存记录'}
        </button>
      </form>
    </Sheet>
  );
}
