// 移动端通用组件：底部弹层（Sheet）、数量 Chip、ActionSheet

import { useEffect, useRef, useState } from 'react';
import { fmtScaled, QTY_SCALE } from '../engine/money';

import { roundQty } from '../engine/journal';

/** 底部弹层（iOS Action Sheet 风格） */
export function Sheet({ title, onClose, manageFocus = false, children }: {
  title: string; onClose: () => void; manageFocus?: boolean; children: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!manageFocus) return;
    const previous = document.activeElement;
    const dialog = panel.current;
    const bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!dialog?.contains(previous)) dialog?.querySelector('button')?.focus();
    return () => {
      document.body.style.overflow = bodyOverflow;
      if (previous instanceof HTMLElement && previous.isConnected && !dialog?.contains(previous)) previous.focus();
    };
  }, [manageFocus]);
  return (
    <div className="mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} className="sheet" role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        } else if (event.key === 'Tab' && manageFocus) {
          const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button, input, select, summary, a[href]')]
            .filter(item => !item.matches(':disabled,[type="hidden"]') && item.getClientRects().length > 0);
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}>
        <div className="sheet-grabber" />
        <div className="sheet-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** 居中确认弹窗（危险操作用） */
export function Dialog({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>{children}</div>
    </div>
  );
}

/** 数量（4 位小数）→ 显示串 */
export function fmtQty(n: number): string {
  return fmtScaled(Math.round(n * QTY_SCALE), QTY_SCALE, 4) ?? '0';
}

export function QtyChip({ q4, onCommit, tone }: {
  q4: number;
  onCommit: (qty: number) => void;
  tone: 'buy' | 'sell';
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const label = tone === 'buy' ? '累计买入' : '累计卖出';

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const display = fmtScaled(q4, QTY_SCALE, 4) ?? '0';
  const tryCommit = () => {
    const value = draft.trim();
    const number = Number(value);
    if ((value && !/^\d+(\.\d{1,4})?$/.test(value)) || !Number.isSafeInteger(Math.round(number * QTY_SCALE))) {
      setInvalid(true);
      return;
    }
    onCommit(roundQty(number));
    setEditing(false);
  };

  if (!editing) {
    return <button type="button" className={'qty-chip qty-' + tone} aria-label={'修正' + label + ' ' + display + ' 份'}
      onClick={() => { setDraft(display); setInvalid(false); setEditing(true); }}>{display} 份</button>;
  }
  return (
    <span className={'qty-edit' + (invalid ? ' invalid' : '')}>
      <input ref={inputRef} className="qty-input" aria-label={label} aria-invalid={invalid} value={draft} inputMode="decimal"
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') tryCommit();
          else if (event.key === 'Escape') setEditing(false);
        }}
        onBlur={tryCommit} autoFocus />
      <button className="qty-ok" type="button" aria-label="保存累计数量" onMouseDown={event => event.preventDefault()} onClick={tryCommit}>✓</button>
    </span>
  );
}

export function downloadFile(blob: Blob, filename: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export function useDownload() {
  return (content: string, filename: string) => downloadFile(new Blob([content], { type: 'application/json' }), filename);
}
