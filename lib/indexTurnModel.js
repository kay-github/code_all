const RULE = Object.freeze({ phase: .15, entry: .085, limit: .115, peakAge: 70, momentum: 5, cooldown: 20 });
const VERSION = 'turn-8.5-v1';
const REGISTRY = [
  ['000001', '上证指数'], ['000300', '沪深300'], ['399001', '深证成指'], ['399006', '创业板指'],
  ['000688', '科创50'], ['000016', '上证50'], ['000905', '中证500'], ['000852', '中证1000'],
  ['000985', '中证全指'], ['000906', '中证800'], ['000903', '中证A100'], ['000010', '上证180'],
  ['000009', '上证380'], ['399106', '深证综指'], ['399330', '深证100'], ['399007', '深证300'],
  ['399673', '创业板50'], ['399303', '国证2000'], ['399317', '国证A指'],
].map(([code, name]) => ({ code, name, symbol: (code.startsWith('399') ? 'sz' : 'sh') + code }));
const DIRECTIONS = { up: '上涨反转', down: '下跌风险' };
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function initialState() {
  return {
    asOf: '', bar: -1, phase: 0, low: null, high: null, recent: [],
    active: null, lastBars: { up: -RULE.cooldown, down: -RULE.cooldown },
    lastEvent: null, signal: null, momentum: null,
  };
}

function consume(state, date, close) {
  if (!ISO_DAY.test(date) || date <= state.asOf || !Number.isFinite(close) || close <= 0) {
    throw new Error('指数日线日期或收盘价无效');
  }
  const bar = state.bar + 1;
  const current = { date, close, bar };
  const momentum = state.recent.length === RULE.momentum ? close / state.recent[0] - 1 : null;
  let { phase, low, high } = state;

  // Only the extremes observed through this close are available. A confirmed
  // phase starts tracking its next extreme at the confirming bar.
  if (phase <= 0 && (!low || close <= low.close)) low = current;
  if (phase <= 0 && close >= low.close * (1 + RULE.phase)) {
    phase = 1;
    high = current;
  } else {
    if (phase >= 0 && (!high || close >= high.close)) high = current;
    if (phase >= 0 && close <= high.close * (1 - RULE.phase)) {
      phase = -1;
      low = current;
    }
  }
  const extreme = phase === 1 ? high : phase === -1 ? low : null;
  const distance = extreme && close / extreme.close - 1;
  const reverse = phase * -distance;
  let active = null;
  if (extreme && bar - extreme.bar <= RULE.peakAge && reverse >= RULE.entry && reverse <= RULE.limit) {
    if (phase === -1 && momentum > 0) active = 'up';
    if (phase === 1 && momentum < 0) active = 'down';
  }
  const signal = active && state.active !== active && bar - state.lastBars[active] >= RULE.cooldown ? active : null;
  const lastBars = signal ? { ...state.lastBars, [signal]: bar } : state.lastBars;
  const lastEvent = signal
    ? { date, direction: signal, close, distance, momentum, extremeDate: extreme.date, extremeAge: bar - extreme.bar }
    : state.lastEvent;
  return {
    asOf: date, bar, phase, low, high, recent: [...state.recent, close].slice(-RULE.momentum),
    active, lastBars, lastEvent, signal, momentum,
  };
}

function statusRow(index, state) {
  const extreme = state.phase === 1 ? state.high : state.phase === -1 ? state.low : null;
  const close = state.recent.at(-1);
  return {
    code: index.code, name: index.name, close, phase: state.phase, momentum: state.momentum,
    distance: extreme ? close / extreme.close - 1 : null, extremeDate: extreme?.date ?? null,
    extremeAge: extreme ? state.bar - extreme.bar : null, signal: state.signal,
    lastAlertDate: state.lastEvent?.date ?? null, lastAlertDirection: state.lastEvent?.direction ?? null,
  };
}

function daySignals(states) {
  return REGISTRY.flatMap(index => states[index.code].signal ? [{
    code: index.code, name: index.name, ...states[index.code].lastEvent,
  }] : []);
}

module.exports = { RULE, VERSION, REGISTRY, DIRECTIONS, ISO_DAY, consume, initialState, statusRow, daySignals };
