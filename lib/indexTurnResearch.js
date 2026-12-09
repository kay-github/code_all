const { LIVE_FROM } = require('./indexTurnNotices');

const EVALUATION = Object.freeze({ horizon: 63, minLead: 5, minMove: .04, maxBeforePivot: 10 });
const emptySide = () => ({ alerts: 0, matched: 0, turns: 0, covered: 0 });

function publicResearch(research) {
  return {
    from: LIVE_FROM, asOf: research?.asOf ?? null, evaluation: EVALUATION,
    outcomes: research?.totals ?? { up: emptySide(), down: emptySide() },
    pending: research?.pending.length ?? 0, weekly: research?.weekly ?? [],
  };
}

function mondayOf(date) {
  const parsed = new Date(date + 'T00:00:00Z');
  parsed.setUTCDate(parsed.getUTCDate() - (parsed.getUTCDay() + 6) % 7);
  return parsed.toISOString().slice(0, 10);
}

function advanceResearch(research, previous, current, date, alerts) {
  if (date < LIVE_FROM) return research;
  const started = research || {
    asOf: null, pending: [], totals: { up: emptySide(), down: emptySide() }, weekly: [],
    begin: Object.fromEntries(Object.entries(current).map(([code, value]) => [code, value.bar])),
  };
  const totals = { up: { ...started.totals.up }, down: { ...started.totals.down } };
  const pending = started.pending.map(item => ({ ...item }));
  let weekly = started.weekly;
  if (started.asOf && mondayOf(date) !== mondayOf(started.asOf)) {
    weekly = [{ asOf: started.asOf, outcomes: started.totals, pending: pending.length }, ...weekly].slice(0, 26);
  }
  for (const [code, after] of Object.entries(current)) {
    const before = previous[code];
    if (!before.phase || !after.phase || before.phase === after.phase) continue;
    const pivot = before.phase > 0 ? before.high : before.low;
    const direction = after.phase > 0 ? 'up' : 'down';
    const close = after.recent.at(-1);
    const target = pending.find(row => {
      if (row.code !== code || row.direction !== direction || row.confirmation) return false;
      const gap = after.bar - row.bar;
      return gap >= EVALUATION.minLead && gap <= EVALUATION.horizon
        && row.bar >= pivot.bar - EVALUATION.maxBeforePivot
        && (close / row.close - 1) * after.phase >= EVALUATION.minMove;
    });
    if (target) target.confirmation = date;
    if (pivot.bar - EVALUATION.maxBeforePivot >= started.begin[code]) {
      totals[direction].turns += 1;
      totals[direction].covered += Number(Boolean(target));
    }
  }
  for (const alert of alerts) {
    pending.push({ code: alert.code, date, direction: alert.direction, close: alert.close, bar: current[alert.code].bar });
  }
  const remaining = pending.filter(row => {
    if (current[row.code].bar - row.bar < EVALUATION.horizon) return true;
    const total = totals[row.direction];
    total.alerts += 1;
    total.matched += Number(Boolean(row.confirmation));
    return false;
  });
  return { ...started, asOf: date, totals, pending: remaining, weekly };
}

module.exports = { advanceResearch, publicResearch };
