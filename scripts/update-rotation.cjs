const fs = require('node:fs');
const path = require('node:path');
const rotation = require('../lib/sectorRotation');
const trial = require('../lib/sectorRotationTrial');

async function update({ dir = path.resolve(__dirname, '../tools/sector-rotation'), now = new Date(),
                        loadSnapshot, loadMarket } = {}) {
  const file = name => path.join(dir, name + '.json');
  const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  const seed = read('trial-opening');
  const snapshot = read('snapshot');
  const state = fs.existsSync(file('trial-state')) ? read('trial-state') : trial.initialState(seed);
  const data = new Map([[rotation.PATH, snapshot], [trial.PATH, state]]);
  const store = {
    read: key => ({ value: data.get(key) }),
    write: (key, value) => data.set(key, value),
  };
  const expected = rotation.previousWorkday(rotation.completedThrough(now));
  if (snapshot.asOf === state.asOf && state.asOf >= expected) return 'current';
  await rotation.refreshStoredSnapshot({ store, seed: snapshot, now, load: loadSnapshot });
  await trial.refresh({ store, seed, now, load: loadMarket });
  const next = data.get(rotation.PATH);
  const ledger = data.get(trial.PATH);
  if (next.asOf !== ledger.asOf || ledger.asOf < state.asOf ||
      next.asOf < snapshot.asOf || ledger.days.length < state.days.length ||
      next.current.length !== rotation.SECTORS.length) throw Error('板块快照和前瞻账本不一致，保留上版');
  if (ledger.asOf === state.asOf && next.asOf === snapshot.asOf) return 'source_pending';
  for (const [name, obj] of [['snapshot', next], ['trial-state', ledger]]) {
    fs.writeFileSync(file(name), JSON.stringify(obj, null, 2) + '\n');
  }
  return 'published ' + next.asOf + ' / ' + ledger.days.length + ' sessions';
}
module.exports = update;
if (require.main === module) update().then(console.log).catch(err => { console.error(err); process.exitCode = 1; });
