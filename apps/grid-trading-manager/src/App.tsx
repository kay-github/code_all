import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { AppData, LedgerEntry, Variety, genId } from './engine/types';
import { cloneSeed } from './engine/seed';
import { addJournalQty, applyJournalChange } from './engine/journal';
import { collectActivity, revertRecord, type RecordRef } from './engine/activity';
import { loadData, parseImport, saveData, STORAGE_KEY } from './storage';
import { applyTheme, loadThemeChoice, resolveTheme, saveThemeChoice, ThemeChoice } from './theme';
import { useAccount } from './hooks/useAccount';
import { useCloudSync } from './hooks/useCloudSync';
import OverviewPage, { CreateSheet, VarietyManagement } from './components/OverviewPage';
import SettingsPage from './components/SettingsPage';
import WorkbenchPage from './components/WorkbenchPage';
import ConfigPage from './components/ConfigPage';
import LedgerPage from './components/LedgerPage';
import RecordTradeSheet, { type TradeTarget } from './components/RecordTradeSheet';
import { fmtQty } from './components/ui';

type Tab = 'varieties' | 'ledger' | 'settings';
type StackRoute =
  | { page: 'workbench'; id: string }
  | { page: 'config'; id: string };

interface BookState {
  data: AppData | null;
  notice?: { text: string; record?: RecordRef };
}

function replaceVariety(data: AppData, item: Variety): AppData {
  return { ...data, varieties: data.varieties.map(variety => variety.id === item.id ? item : variety) };
}

export default function App() {
  const [{ data, notice }, setBook] = useState<BookState>({ data: null });
  const setData = useCallback((update: SetStateAction<AppData | null>) => {
    setBook(state => ({ ...state, data: typeof update === 'function' ? update(state.data) : update }));
  }, []);
  const [dataKey, setDataKey] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<{ msg: string; raw: string | null } | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('varieties');
  const [stack, setStack] = useState<StackRoute | null>(null);
  const [trade, setTrade] = useState<TradeTarget | null>(null);
  const [lastTradeId, setLastTradeId] = useState('');
  const [ledgerId, setLedgerId] = useState('');
  const [creating, setCreating] = useState(false);
  const overviewScroll = useRef(0);
  const [theme, setTheme] = useState<ThemeChoice>(() => loadThemeChoice());

  // 账号与云备份（FR-10）：未登录时完全惰性，不发任何请求
  const account = useAccount();

  // 应用主题（含「跟随系统」时监听系统偏好变化）
  useEffect(() => {
    applyTheme(resolveTheme(theme));
    if (theme !== 'auto' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme(resolveTheme('auto'));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  const onThemeChange = useCallback((c: ThemeChoice) => {
    setTheme(c);
    saveThemeChoice(c);
  }, []);
  const onToggleTheme = useCallback(() => {
    const next = resolveTheme(theme) === 'dark' ? 'light' : 'dark';
    setTheme(next);
    saveThemeChoice(next);
  }, [theme]);

  const expectedKey = account.userId ? `${STORAGE_KEY}:${account.userId}` : STORAGE_KEY;
  useEffect(() => {
    if (account.checking) return;
    setBook({ data: null });
    setDataKey(null);
    setLoadErr(null);
    setStack(null);
    setTab('varieties');
    setTrade(null);
    setCreating(false);
    setLedgerId('');
    setLastTradeId('');
    overviewScroll.current = 0;
    const res = loadData(window.localStorage, expectedKey);
    if (res.error) setLoadErr({ msg: res.error, raw: res.raw });
    else if (res.data) setData(res.data);
    else setData(cloneSeed()); // 首次使用 → 默认 4 品种（FR-07）
    setDataKey(expectedKey);
  }, [account.checking, expectedKey, setData]);

  useEffect(() => {
    if (!data || dataKey !== expectedKey) return;
    const result = saveData(window.localStorage, data, dataKey);
    setSaveErr(result.ok ? null : result.error ?? '本地保存失败');
  }, [data, dataKey, expectedKey]);

  // 云端同步（FR-10）：未登录时 phase='off'，零请求。云端只是镜像，本地始终是真值。
  const replaceData = useCallback((d: AppData) => setBook({ data: d }), []);
  const sync = useCloudSync({
    data: dataKey === expectedKey ? data : null,
    replaceData,
    signedIn: account.signedIn && dataKey === expectedKey,
    userId: dataKey === expectedKey ? account.userId : null,
  });

  const findVariety = useCallback(
    (id: string) => data?.varieties.find((v) => v.id === id) ?? null,
    [data],
  );
  const records = useMemo(() => collectActivity(data?.varieties ?? []), [data]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setBook(state => state.notice === notice ? { ...state, notice: undefined } : state), 5500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    window.scrollTo(0, !stack && tab === 'varieties' ? overviewScroll.current : 0);
  }, [tab, stack]);

  const upsertVariety = useCallback((v: Variety) => {
    setData((d) => {
      if (!d) return d;
      const idx = d.varieties.findIndex((x) => x.id === v.id);
      const varieties = idx >= 0 ? d.varieties.map((x) => (x.id === v.id ? v : x)) : [...d.varieties, v];
      return { ...d, varieties };
    });
  }, [setData]);

  const updateVariety = (id: string, update: (current: Variety) => Variety) => {
    setData(current => {
      const before = current?.varieties.find(item => item.id === id);
      return current && before ? replaceVariety(current, update(before)) : current;
    });
  };

  const deleteVariety = useCallback((id: string) => {
    setData((d) => (d ? { ...d, varieties: d.varieties.filter((x) => x.id !== id) } : d));
  }, [setData]);

  const duplicateVariety = useCallback((id: string, includeRecords: boolean) => {
    setData((d) => {
      if (!d) return d;
      const src = d.varieties.find((x) => x.id === id);
      if (!src) return d;
      const copy: Variety = JSON.parse(JSON.stringify(src));
      copy.id = genId();
      const base = src.name + ' 副本';
      const names = new Set(d.varieties.map(item => item.name));
      copy.name = base;
      for (let n = 2; names.has(copy.name); n += 1) copy.name = base + ' ' + n;
      if (!includeRecords) {
        copy.journal = {};
        copy.ledger = [];
      }
      const idx = d.varieties.findIndex((x) => x.id === id);
      const varieties = [...d.varieties];
      varieties.splice(idx + 1, 0, copy);
      return { ...d, varieties };
    });
  }, [setData]);

  const resetAll = useCallback(() => setBook({ data: cloneSeed() }), []);

  const importData = useCallback((text: string) => {
    const parsed = parseImport(text); // 非法时抛错，由调用方捕获展示
    setBook({ data: parsed });
  }, []);

  const rememberOverview = () => {
    if (tab === 'varieties' && !stack) overviewScroll.current = window.scrollY;
  };
  const openPosition = (id: string, page: StackRoute['page'] = 'workbench') => {
    rememberOverview();
    setTab('varieties');
    setStack({ page, id });
  };
  const openTab = (next: Tab) => {
    rememberOverview();
    setStack(null);
    setTab(next);
    if (next === 'ledger') setLedgerId('');
  };
  const openLedger = (id: string) => {
    openTab('ledger');
    setLedgerId(id);
  };
  const saveTrade = (source: Variety, rowId: string, field: LedgerEntry['field'], quantity: number) => {
    setBook(state => {
      const current = state.data?.varieties.find(item => item.id === source.id);
      if (!state.data || current !== source) return { ...state, notice: { text: '账本已更新，请重新核对档位后录入。' } };
      const updated = addJournalQty(source, rowId, field, quantity);
      const ledger = updated.ledger ?? [];
      const index = ledger.length - 1;
      return {
        data: replaceVariety(state.data, updated),
        notice: {
          text: source.name + ' · 已记' + (field === 'buyQty' ? '买入 ' : '卖出 ') + fmtQty(quantity) + ' 份',
          record: { varietyId: source.id, index, entry: ledger[index] },
        },
      };
    });
    setLastTradeId(source.id);
    setTrade(null);
  };
  const undo = (record: RecordRef) => {
    setBook(state => {
      const current = state.data?.varieties.find(item => item.id === record.varietyId);
      if (!state.data || !current) return { ...state, notice: { text: '这笔记录已不可撤销。' } };
      const result = revertRecord(current, record);
      if (!result.entry) return { ...state, notice: { text: '账本已更新，请在流水中重新核对。' } };
      return { data: replaceVariety(state.data, result.variety), notice: { text: '已撤销，流水保留冲正记录。' } };
    });
  };

  if (loadErr) {
    return (
      <div className="phone">
        <div className="error-screen">
          <div className="error-icon">⚠️</div>
          <h2>本地数据无法读取</h2>
          <p className="muted">{loadErr.msg}</p>
          {loadErr.raw && (
            <button
              className="btn"
              onClick={() => {
                const blob = new Blob([loadErr.raw!], { type: 'application/json' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'grid-data-recovery.json';
                a.click();
              }}
            >
              导出原始数据（抢救备份）
            </button>
          )}
          <button className="btn btn-danger" onClick={() => { setLoadErr(null); resetAll(); }}>
            放弃并恢复默认数据
          </button>
        </div>
      </div>
    );
  }

  if (account.checking || dataKey !== expectedKey || !data) return <div className="phone"><p className="muted loading-text">加载中…</p></div>;

  // 存储写入失败提示（全局可见，可关闭）
  const saveBanner = saveErr ? (
    <div className="banner banner-error save-banner" role="alert">
      <span>⚠️ {saveErr}</span>
      <button className="btn btn-mini" onClick={() => setSaveErr(null)}>知道了</button>
    </div>
  ) : null;

  if (stack?.page === 'config') {
    const v = findVariety(stack.id);
    if (v) {
      return (
        <>
          {saveBanner}
          <ConfigPage
            key={v.id}
            variety={v}
            theme={resolveTheme(theme)}
            onToggleTheme={onToggleTheme}
            existingNames={data.varieties.map((x) => x.name)}
            onBack={() => setStack({ page: 'workbench', id: v.id })}
            onSave={(nv) => {
              upsertVariety(nv);
              setStack({ page: 'workbench', id: nv.id });
            }}
          />
        </>
      );
    }
  }

  const active = stack?.page === 'workbench' ? findVariety(stack.id) : null;
  return (
    <div className="phone app-shell">
      <header className="app-header">
        <span className="app-mark" aria-hidden="true"><HomeIcon /></span>
        <h1>网格交易</h1>
        <span className="muted small">{account.signedIn ? '账号账本' : '本机账本'}</span>
      </header>
      {saveBanner}
      {(sync.phase === 'choosing' || sync.phase === 'error') && tab !== 'settings' && (
        <div className="app-sync-alert">
          <span>{sync.phase === 'choosing' ? '检测到同步冲突' : '云端同步需要处理'}</span>
          <button className="app-text-btn" type="button" onClick={() => openTab('settings')}>查看同步</button>
        </div>
      )}
      {active ? (
        <WorkbenchPage
          key={active.id}
          variety={active}
          onBack={() => openTab('varieties')}
          onOpenConfig={() => openPosition(active.id, 'config')}
          onOpenLedger={() => openLedger(active.id)}
          onRecord={rowId => setTrade({ varietyId: active.id, rowId })}
          onUpdateJournal={(rowId, field, qty) => updateVariety(active.id, current => applyJournalChange(current, rowId, field, qty))}
          onUpdateQuote={patch => updateVariety(active.id, current => ({ ...current, ...patch }))}
        />
      ) : tab === 'ledger' ? (
        <LedgerPage varieties={data.varieties} records={records} varietyId={findVariety(ledgerId) ? ledgerId : ''} onFilter={setLedgerId} onUndo={undo} />
      ) : tab === 'varieties' ? (
        <OverviewPage data={data} records={records} onOpen={openPosition} onRecord={id => setTrade({ varietyId: id })}
          onOpenLedger={() => openLedger('')} onCreate={() => setCreating(true)} />
      ) : (
        <SettingsPage data={data} theme={theme} account={account} sync={sync} onThemeChange={onThemeChange}
          onImport={importData} onReset={resetAll}
          management={<VarietyManagement varieties={data.varieties} onCreate={() => setCreating(true)}
            onConfig={id => openPosition(id, 'config')} onDuplicate={duplicateVariety} onDelete={deleteVariety} />}
        />
      )}

      <nav className="tabbar" aria-label="底部导航">
        <button className="tab-item" aria-current={tab === 'varieties' ? 'page' : undefined} type="button" onClick={() => openTab('varieties')}>
          <HomeIcon /><span>工作台</span>
        </button>
        <button className="tab-item" aria-current={tab === 'ledger' ? 'page' : undefined} type="button" onClick={() => openTab('ledger')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" /></svg>
          <span>流水</span>
        </button>
        <button className="btn btn-primary nav-record" type="button" onClick={() => {
          const target = active ?? findVariety(lastTradeId) ?? data.varieties[0];
          if (target) setTrade({ varietyId: target.id });
          else setCreating(true);
        }}><span aria-hidden="true">＋</span> {data.varieties.length ? '记成交' : '新增标的'}</button>
        <button className="tab-item" aria-current={tab === 'settings' ? 'page' : undefined} type="button" onClick={() => openTab('settings')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
          <span>更多</span>
        </button>
      </nav>
      {notice && (
        <div className="trade-notice">
          <span role="status">{notice.text}</span>
          {notice.record && <button className="app-text-btn" type="button" onClick={() => undo(notice.record!)}>撤销刚才记录</button>}
        </div>
      )}
      {trade && <RecordTradeSheet varieties={data.varieties} target={trade} onSave={saveTrade} onClose={() => setTrade(null)} />}
      {creating && <CreateSheet existingNames={data.varieties.map(item => item.name)} onCancel={() => setCreating(false)}
        onSubmit={form => {
          const id = genId();
          upsertVariety({
            id, name: form.name.trim(), code: form.code.trim(), basePrice: form.basePrice, gridStep: form.gridStep,
            nets: [{ type: '小网', startGrid: 0, endGrid: 5, anchorGrid: null }], journal: {}, ledger: [],
          });
          setCreating(false);
          openPosition(id, 'config');
        }} />}
    </div>
  );
}

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" /><path d="M4 12h16m-8-8v16" />
    </svg>
  );
}
