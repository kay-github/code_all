import { fmtPct } from './money';
import { revertLastChange, RevertResult } from './journal';
import { LedgerEntry, Variety } from './types';

export interface RecordRef {
  varietyId: string;
  index: number;
  entry: LedgerEntry;
}

export interface ActivityRecord extends RecordRef {
  name: string;
  level: string;
  latest: boolean;
}

export function levelLabel(variety: Variety, rowId: string): string {
  const [netIndex, gridIndex] = rowId.split(':').map(Number);
  const net = variety.nets[netIndex];
  if (!net || gridIndex < net.startGrid || gridIndex > net.endGrid || !Number.isInteger(gridIndex)) {
    return '历史档位 ' + rowId;
  }
  return '第 ' + (netIndex + 1) + ' 网 · ' + net.type + ' · ' + fmtPct(gridIndex * Math.round(variety.gridStep * 10000));
}

export function collectActivity(varieties: Variety[]): ActivityRecord[] {
  return varieties.flatMap(variety => {
    const ledger = variety.ledger ?? [];
    return ledger.map((entry, index) => ({
      varietyId: variety.id,
      name: variety.name,
      level: levelLabel(variety, entry.rowId),
      index,
      entry,
      latest: index === ledger.length - 1,
    }));
  }).sort((left, right) => right.entry.ts - left.entry.ts || right.index - left.index);
}

/** Undo the record the user saw, even if a newer account snapshot has since arrived. */
export function revertRecord(variety: Variety, record: RecordRef): RevertResult {
  const ledger = variety.ledger ?? [];
  const current = ledger[ledger.length - 1];
  const before = record.entry;
  if (!current || variety.id !== record.varietyId || record.index !== ledger.length - 1
    || current.revert || current.ts !== before.ts || current.rowId !== before.rowId
    || current.field !== before.field || current.from !== before.from || current.to !== before.to || current.op !== before.op) {
    return { variety, entry: null, reason: 'stale' };
  }
  return revertLastChange(variety);
}
