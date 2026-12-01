const test = require('node:test');
const assert = require('node:assert/strict');
const {alignEventWindow, pointAt} = require('../tools/industry-heat/compare.js');

const history = [
  {date: '2020-01-01', basket: 10, drawdown: -0.1, pb_median: 1, pe_positive_median: 10, profit_growth_1y: 0.1},
  {date: '2020-01-02', basket: 11, drawdown: -0.05, pb_median: 1.1, pe_positive_median: 11, profit_growth_1y: 0.2},
  {date: '2020-01-03', basket: 12, drawdown: 0, pb_median: 1.2, pe_positive_median: 12, profit_growth_1y: 0.3},
  {date: '2020-01-06', basket: 13, drawdown: 0.02, pb_median: 1.3, pe_positive_median: 13, profit_growth_1y: 0.4},
];

test('event alignment starts exactly at T+0 = 100', () => {
  const result = alignEventWindow(history, '2020-01-02', 2);
  assert.equal(result.anchorDate, '2020-01-02');
  assert.equal(result.available, 2);
  assert.equal(result.complete, true);
  assert.deepEqual(result.points.map(point => point.t), [0, 1, 2]);
  assert.equal(result.points[0].value, 100);
  assert.equal(result.points[1].value, 12 / 11 * 100);
  assert.equal(result.points[2].value, 13 / 11 * 100);
});

test('horizon keeps missing days as not walked instead of filling them', () => {
  const result = alignEventWindow(history, '2020-01-02', 5);
  assert.equal(result.available, 2);
  assert.equal(result.complete, false);
  assert.equal(pointAt(result, 3), null);
});

test('anchor before history returns an empty series', () => {
  const result = alignEventWindow(history, '2019-12-01', 3);
  assert.equal(result.anchorIndex, -1);
  assert.equal(result.available, -1);
  assert.deepEqual(result.points, []);
});

test('anchor after the last row returns an empty series', () => {
  const result = alignEventWindow(history, '2020-02-01', 3);
  assert.equal(result.anchorIndex, -1);
  assert.equal(result.available, -1);
});
