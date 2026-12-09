const fs = require('node:fs');
const path = require('node:path');
const { consume, initialState, REGISTRY, VERSION } = require('../lib/indexTurnModel');

const inputPath = process.argv[2];
if (!inputPath) throw Error('Provide the verified close-history JSON');
const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const states = {};
const recent = [];
for (const index of REGISTRY) {
  let state = initialState();
  const item = input.series[index.code];
  if (!item || item.rows.length < 500) throw Error(index.code + ' history incomplete');
  for (const [date, close] of item.rows) {
    state = consume(state, date, close);
    if (state.signal) recent.push({ code: index.code, name: index.name, ...state.lastEvent });
  }
  if (state.signal !== item.alert || state.asOf !== input.asOf) throw Error(index.code + ' Python replay mismatch');
  states[index.code] = state;
}
const seed = {
  version: VERSION, asOf: input.asOf, generatedAt: new Date().toISOString(),
  source: input.source, states,
  recent: recent.sort((left, right) => right.date.localeCompare(left.date) || left.code.localeCompare(right.code)).slice(0, 80),
};
const output = path.join(__dirname, '..', 'lib', 'indexTurnSeed.json');
fs.writeFileSync(output, JSON.stringify(seed) + '\n');
console.log(`Seed: ${input.asOf}, ${REGISTRY.length} indexes, ${recent.filter(item => item.date === input.asOf).length} new signals`);
