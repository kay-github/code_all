import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LedgerEntry, NetType, Variety } from '../engine/types';
import { computeSummary, expandRows, RowView } from '../engine/engine';
import { fmtMoney, fmtPct, fmtScaled, PRICE_SCALE, QTY_SCALE } from '../engine/money';
import { varietyToCsv, csvFileName } from '../csv';
import { varietyToXlsxBlob, xlsxFileName } from '../xlsx';
import { downloadFile, QtyChip, Sheet } from './ui';

interface Props {
  variety: Variety;
  onBack: () => void;
  onOpenConfig: () => void;
  onOpenLedger: () => void;
  onRecord: (rowId?: string) => void;
  onUpdateJournal: (rowId: string, field: LedgerEntry['field'], quantity: number) => void;
  onUpdateQuote: (patch: { lastPrice: number; lastPriceAt: number }) => void;
}

const FILTERS = ['全部', '小网', '中网', '大网'] as const;
const RULE_LABEL: Record<RowView['sellRule'], string> = {
  first: '首档：基准价 × (1 + 步长)',
  anchor: '锚点行',
  prev: '上一档买入价',
};
const PRICE_KEYS = ['price', 'last', 'lastPrice', 'lastprice', 'f43', 'current', 'currentPrice', 'now', 'close', 'zkj', 'dwj'];
/** 明确不是价格、必须跳过的字段（否则标的代码 159691 会被误当价格） */
const CODE_KEYS = new Set(['code', 'symbol', 'id', 'fundcode', 'stockcode', 'secid', 'ticker', 'name', 'market']);
const plausiblePrice = (n: number): boolean => Number.isFinite(n) && n > 0 && n < 1e6;

/** 从纯文本中提取价格：兼容新浪/腾讯行情串，其次优先「带小数」的数字 */
function parsePriceText(s: string): number | null {
  const quoted = s.match(/"([^"]+)"/);
  if (quoted) {
    const raw = quoted[1];
    const parts = raw.split(raw.includes('~') ? '~' : ',');
    // 两家行情串的「现价」均在第 4 个字段（索引 3），退化时试 1/2
    for (const i of [3, 1, 2]) {
      const n = Number(parts[i]);
      if (plausiblePrice(n)) return n;
    }
  }
  const nums = s.match(/\d+(?:\.\d+)?/g) ?? [];
  const decimal = nums.find((x) => x.includes('.') && plausiblePrice(Number(x)));
  if (decimal) return Number(decimal);
  const plain = nums.find((x) => plausiblePrice(Number(x)) && !/^\d{6}$/.test(x));
  return plain ? Number(plain) : null;
}

const findPrice = (o: unknown, depth = 0): number | null => {
    if (o == null || depth > 8) return null;
    if (typeof o === 'number') return plausiblePrice(o) ? o : null;
    if (typeof o === 'string') return parsePriceText(o);
    if (Array.isArray(o)) {
      for (const it of o) { const p = findPrice(it, depth + 1); if (p != null) return p; }
      return null;
    }
    if (typeof o === 'object') {
      const obj = o as Record<string, unknown>;
      for (const k of PRICE_KEYS) {
        if (k in obj) { const p = findPrice(obj[k], depth + 1); if (p != null) return p; }
      }
      for (const k of Object.keys(obj)) {
        if (CODE_KEYS.has(k.toLowerCase())) continue;
        const p = findPrice(obj[k], depth + 1);
        if (p != null) return p;
      }
    }
    return null;
  };

export default function WorkbenchPage({ variety, onBack, onOpenConfig, onOpenLedger, onRecord, onUpdateJournal, onUpdateQuote }: Props) {
  const rows = useMemo(() => expandRows(variety), [variety]);
  const summary = useMemo(() => computeSummary(rows), [rows]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('全部');
  const [showPrice, setShowPrice] = useState(false);
  const [priceDraft, setPriceDraft] = useState('');
  const [manualPrice, setManualPrice] = useState<string | null>(null);
  const [autoQuote, setAutoQuote] = useState(false);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteMessage, setQuoteMessage] = useState('');
  const quoteRequest = useRef<AbortController | null>(null);
  const quoteCallback = useRef(onUpdateQuote);
  useEffect(() => { quoteCallback.current = onUpdateQuote; }, [onUpdateQuote]);

  const quoteUrl = variety.quoteUrl?.trim();
  const refreshQuote = useCallback(async () => {
    if (!quoteUrl || quoteRequest.current) return;
    const request = new AbortController();
    quoteRequest.current = request;
    setQuoteBusy(true);
    try {
      const res = await fetch(quoteUrl, { cache: 'no-store', signal: request.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.text();
      let price: number | null;
      try { price = findPrice(JSON.parse(body)); } catch { price = findPrice(body); }
      if (price === null) throw new Error('未识别出价格');
      if (request.signal.aborted) return;
      quoteCallback.current({ lastPrice: price, lastPriceAt: Date.now() });
      setManualPrice(null);
      setQuoteMessage('行情已更新');
    } catch (error) {
      if (!request.signal.aborted) setQuoteMessage('行情获取失败：' + (error instanceof Error ? error.message : '未知错误'));
    } finally {
      if (quoteRequest.current === request) {
        quoteRequest.current = null;
        setQuoteBusy(false);
      }
    }
  }, [quoteUrl]);
  useEffect(() => () => quoteRequest.current?.abort(), [quoteUrl]);
  useEffect(() => {
    if (!autoQuote) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && !window.frameElement?.hasAttribute('hidden')) void refreshQuote();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [autoQuote, refreshQuote]);

  const currentPrice = manualPrice === '' ? null : manualPrice === null ? variety.lastPrice : Number(manualPrice);
  const currentU4 = currentPrice == null ? null : Math.round(currentPrice * PRICE_SCALE);
  const money = (value: bigint | null) => value === null ? '—' : '¥' + fmtMoney(value);
  const groups = useMemo(() => {
    const map = new Map<number, RowView[]>();
    for (const row of rows) {
      if (filter !== '全部' && row.netType !== filter) continue;
      const group = map.get(row.netIndex);
      if (group) group.push(row);
      else map.set(row.netIndex, [row]);
    }
    return [...map];
  }, [rows, filter]);
  const validPrice = /^\d+(\.\d{1,4})?$/.test(priceDraft.trim()) && plausiblePrice(Number(priceDraft));
  const applyPrice = () => {
    setManualPrice(priceDraft.trim());
    setShowPrice(false);
  };

  return (
    <main className="page app-page app-position">
      <button className="app-text-btn position-back" type="button" onClick={onBack}>‹ 我的标的</button>
      <header className="app-section-head position-title">
        <div><h2>{variety.name}</h2><div className="muted small">{[variety.code, '步长 ' + fmtPct(Math.round(variety.gridStep * 10000))].filter(Boolean).join(' · ')}</div></div>
        <button className="btn btn-primary" type="button" onClick={() => onRecord()}>记成交</button>
      </header>
      <section className="app-asset position-summary">
        <div><div className="muted small">参考价</div><strong className="num position-price">{fmtScaled(currentU4, PRICE_SCALE, 4) ?? '—'}</strong></div>
        <div><div className="muted small">账本剩余</div><strong className="num position-price">{fmtScaled(summary.totalRemainingQ4, QTY_SCALE, 4)} 份</strong></div>
        <div className="position-actions">
          <button className="app-text-btn" type="button" onClick={() => {
            setPriceDraft(currentPrice == null ? '' : String(currentPrice));
            setShowPrice(true);
          }}>标注参考价</button>
          <button className="app-text-btn" type="button" onClick={onOpenLedger}>该标的流水 ›</button>
        </div>
        {currentU4 !== null && <p className="muted small position-status">{manualPrice !== null ? '手工标注' : variety.lastPriceAt ? '行情 · ' + new Date(variety.lastPriceAt).toLocaleString('zh-CN', { hour12: false }) : '行情参考'}</p>}
        {quoteMessage && <p className="muted small position-status" role="status">{quoteMessage}</p>}
      </section>
      {variety.basePrice === null && <div className="app-sync-alert">
        <span>未设基准价，可以先记数量。</span><button className="app-text-btn" type="button" onClick={onOpenConfig}>设置基准价</button>
      </div>}

      <div className="seg net-filter" aria-label="按网类型筛选">
        {FILTERS.map(item => <button key={item} type="button" className={'seg-item' + (filter === item ? ' active' : '')} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}
      </div>
      {groups.length === 0 && <p className="app-empty muted">此类型暂无档位</p>}
      {groups.map(([index, group]) => (
        <section className="app-net" key={index}>
          <h3>第 {index + 1} 网 · {group[0].netType} <span className="muted small">{group.length} 档</span></h3>
          {group.map(row => (
            <article className="app-asset grid-level" key={row.rowId}>
              <div className="grid-level-top">
                <div>
                  <strong className="num">{fmtPct(row.levelBp)} 档</strong>
                  <div className="grid-level-prices num">
                    <span>计划买 {fmtScaled(row.buyU4, PRICE_SCALE, 4) ?? '—'}</span>
                    <span>计划卖 {fmtScaled(row.sellU4, PRICE_SCALE, 4) ?? '—'}</span>
                  </div>
                  <div className="muted small num">剩余 {fmtScaled(row.remainingQ4, QTY_SCALE, 4)} 份</div>
                  {row.oversell && <div className="app-note small">累计卖出超过买入</div>}
                  {row.priceInvalid && <div className="app-note small">本档计划买价无效</div>}
                  {currentU4 !== null && row.buyU4 !== null && row.buyU4 > 0 && currentU4 <= row.buyU4 && <div className="app-note small">参考价触及买档</div>}
                  {currentU4 !== null && row.sellU4 !== null && currentU4 >= row.sellU4 && <div className="app-note small">参考价触及卖档</div>}
                </div>
                <button className="btn level-record" type="button" onClick={() => onRecord(row.rowId)}>记这档</button>
              </div>
              <details className="grid-level-details">
                <summary>档位明细与修正</summary>
                <div className="grid-level-extra">
                  <span>累计买入 <QtyChip q4={row.buyQtyQ4} tone="buy" onCommit={qty => onUpdateJournal(row.rowId, 'buyQty', qty)} /></span>
                  <span>累计卖出 <QtyChip q4={row.sellQtyQ4} tone="sell" onCommit={qty => onUpdateJournal(row.rowId, 'sellQty', qty)} /></span>
                  <span>计划买入 {money(row.buyAmountH8)}</span><span>计划卖出 {money(row.sellAmountH8)}</span>
                  <span>价差测算 {money(row.profitH8)}</span><span>{RULE_LABEL[row.sellRule]}{row.anchorBp !== null ? ' · ' + fmtPct(row.anchorBp) : ''}</span>
                </div>
              </details>
            </article>
          ))}
        </section>
      ))}

      <details className="app-disclosure">
        <summary>标的复盘</summary>
        <div className="app-disclosure-body">
          <p>按网格价差测算 <strong className="num">{money(summary.totalProfitH8)}</strong></p>
          <div className="chips">
            <span className="chip">计划买入 {money(summary.totalBuyH8)}</span>
            <span className="chip">计划卖出 {money(summary.totalSellH8)}</span>
            <span className="chip">测算收益率 {summary.profitRate === null ? '—' : (summary.profitRate * 100).toFixed(2) + '%'}</span>
            {(['小网', '中网', '大网'] as NetType[]).map(type => <span className="chip" key={type}>{type} {money(summary.profitByType[type])}</span>)}
          </div>
          <p className="muted small">测算使用计划价格，未计交易费用。</p>
        </div>
      </details>
      <details className="app-disclosure">
        <summary>标的管理</summary>
        <div className="app-disclosure-body position-actions">
          <button className="btn" type="button" onClick={onOpenConfig}>网格参数与行情来源</button>
          {quoteUrl && <>
            <button className="btn" type="button" onClick={() => void refreshQuote()} disabled={quoteBusy}>{quoteBusy ? '行情更新中' : '刷新行情'}</button>
            <button className="btn" type="button" aria-pressed={autoQuote} onClick={() => setAutoQuote(enabled => !enabled)}>每 30 秒刷新 {autoQuote ? '已开启' : '已关闭'}</button>
          </>}
          <button className="btn" type="button" onClick={() => downloadFile(new Blob([varietyToCsv(variety)], { type: 'text/csv;charset=utf-8' }), csvFileName(variety))}>导出 CSV</button>
          <button className="btn" type="button" onClick={() => downloadFile(varietyToXlsxBlob(variety), xlsxFileName(variety))}>导出 XLSX</button>
        </div>
      </details>

      {showPrice && <Sheet title="标注参考价" onClose={() => setShowPrice(false)}>
        <form onSubmit={event => { event.preventDefault(); if (validPrice) applyPrice(); }}>
          <p className="muted small">参考价用于提示触及的档位，计算仍使用网格计划价。</p>
          <label>参考价<input className="input" inputMode="decimal" value={priceDraft} onChange={event => setPriceDraft(event.target.value)} /></label>
          <div className="sheet-actions">
            <button type="button" className="btn" onClick={() => { setManualPrice(''); setShowPrice(false); }}>清除标注</button>
            <button type="submit" className="btn btn-primary" disabled={!validPrice}>确定</button>
          </div>
        </form>
      </Sheet>}
    </main>
  );
}
