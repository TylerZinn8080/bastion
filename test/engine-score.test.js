'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreOf } = require('../engine/scan');
const engine = require('../engine');

const c = (id, status, severity) => ({ id, title: id, status, severity });

test('all-unknown checks give no score', () => {
  const r = scoreOf([c('a', 'unknown', 'high'), c('b', 'unknown', 'critical')]);
  assert.equal(r.score, null);
  assert.match(r.scoreNote, /No score/);
  assert.deepEqual(r.coverage, { measured: 0, unknown: 2, total: 2, measuredWeightPct: 0 });
});

test('empty check list gives no score', () => {
  assert.equal(scoreOf([]).score, null);
});

test('crashed scan gives no score', () => {
  const r = scoreOf([c('a', 'ok', 'high')], { crashed: true, reason: 'boom' });
  assert.equal(r.score, null);
  assert.match(r.scoreNote, /boom/);
});

test('index.js crash fallback: score null, note, zero coverage', async () => {
  const r = engine._internal.failedScan(['kaboom']);
  assert.equal(r.score, null);
  assert.match(r.scoreNote, /failed.*kaboom/);
  assert.deepEqual(r.coverage, { measured: 0, unknown: 0, total: 0, measuredWeightPct: 0 });
  assert.deepEqual(r.checks, []);
});

test('all measured ok gives 100 and no note', () => {
  const r = scoreOf([c('a', 'ok', 'critical'), c('b', 'ok', 'high')]);
  assert.equal(r.score, 100);
  assert.equal(r.scoreNote, null);
  assert.equal(r.coverage.measuredWeightPct, 100);
});

test('risk and warn math over measured weight only', () => {
  // measured: critical 30 (risk) + high 15 (warn) + medium 8 (ok) = 53; penalty 30 + 7.5 = 37.5
  const r = scoreOf([c('a', 'risk', 'critical'), c('b', 'warn', 'high'), c('c', 'ok', 'medium')]);
  assert.equal(r.score, Math.round(100 * (1 - 37.5 / 53)));
  assert.equal(r.score, 29);
});

test('partial coverage shows score with a caveat note', () => {
  // measured 30 + 15 = 45, unknown 8 -> 45/53 = 85%
  const r = scoreOf([c('a', 'ok', 'critical'), c('b', 'warn', 'high'), c('c', 'unknown', 'medium')]);
  assert.equal(r.score, Math.round(100 * (1 - 7.5 / 45)));
  assert.match(r.scoreNote, /covers only the 2 measured checks \(85% of the total weight\)/);
  assert.match(r.scoreNote, /Not measured: c/);
  assert.deepEqual(r.coverage, { measured: 2, unknown: 1, total: 3, measuredWeightPct: 85 });
});

test('less than half the weight measured withholds the score', () => {
  // measured 15, unknown 30 -> 33%
  const r = scoreOf([c('a', 'ok', 'high'), c('b', 'unknown', 'critical')]);
  assert.equal(r.score, null);
  assert.match(r.scoreNote, /1 of 2 checks could not be measured/);
  assert.equal(r.coverage.measuredWeightPct, 33);
});

test('exactly half measured still shows a score', () => {
  const r = scoreOf([c('a', 'ok', 'high'), c('b', 'unknown', 'high')]);
  assert.equal(r.score, 100);
  assert.equal(r.coverage.measuredWeightPct, 50);
});

test('only info-weight checks measured: no score', () => {
  const r = scoreOf([c('a', 'ok', 'info'), c('b', 'unknown', 'high')]);
  assert.equal(r.score, null);
});
