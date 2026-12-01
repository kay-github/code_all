import { describe, expect, it } from 'vitest';
import { collectActivity, revertRecord } from '../engine/activity';
import { addJournalQty } from '../engine/journal';
import { cloneSeed } from '../engine/seed';
import { AppData, LedgerEntry } from '../engine/types';
import { parseImport } from '../storage';

describe('mobile ledger', () => {
  const oldEntry: LedgerEntry = { ts: 1700000000000, rowId: '0:0', field: 'buyQty', from: 0, to: 1000 };

  it('includes legacy and unmapped history in the cross-variety list', () => {
    const data = cloneSeed();
    const [first, second] = data.varieties;
    first.ledger = [oldEntry];
    second.ledger = [{ ...oldEntry, rowId: '9:20', ts: oldEntry.ts + 100 }];
    const original = JSON.stringify(data);
    const records = collectActivity(parseImport(original).varieties);
    expect(records.map(record => record.varietyId)).toEqual([second.id, first.id]);
    expect(records[0].level).toBe('历史档位 9:20');
    expect(records[1].entry).toEqual(oldEntry);
    expect(JSON.stringify(data)).toBe(original);
  });

  it('adds a decimal transaction and appends its reversal without replacing the legacy book', () => {
    const data = cloneSeed();
    const initial = { ...data.varieties[0], ledger: [oldEntry] };
    const recorded = addJournalQty(initial, '0:0', 'buyQty', 12.5);
    const reference = collectActivity([recorded])[0];
    const current = parseImport(JSON.stringify({ version: 1, varieties: [recorded] } satisfies AppData)).varieties[0];
    const undone = revertRecord(current, reference).variety;
    expect(undone.journal).toEqual(initial.journal);
    expect(undone.nets).toEqual(parseImport(JSON.stringify({ version: 1, varieties: [initial] })).varieties[0].nets);
    expect(undone.ledger?.slice(0, 2)).toEqual(recorded.ledger);
    expect(undone.ledger?.[2]).toMatchObject({ rowId: '0:0', from: 1012.5, to: 1000, revert: true });
    expect(revertRecord(undone, reference).reason).toBe('stale');
  });

  it('rejects undoing a record once a newer record changed that book', () => {
    const [variety] = cloneSeed().varieties;
    const first = addJournalQty(variety, '0:0', 'buyQty', 2);
    const record = collectActivity([first])[0];
    const later = addJournalQty(first, '0:0', 'sellQty', 1);
    expect(revertRecord(later, record)).toEqual({ variety: later, entry: null, reason: 'stale' });
  });
});
