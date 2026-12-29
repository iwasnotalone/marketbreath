import test from 'node:test';
import assert from 'node:assert/strict';
import { checkContract } from './validate.mjs';
import { parseRouting, normaliseResult } from '../server/modules/lab/lab.service.mjs';

test('plan validates normalized output, including calendar and execution state boundaries', () => {
  const plan = parseRouting(JSON.stringify({ kind: 'plan', plan: {
    question: '样本收益如何', universe: '沪深', period: '近期', methodology: '复权后收益', outputs: '收益表',
    market: { symbols: ['600000'], start: '2026-12-01', end: '2026-12-02' }
  }})).plan;
  checkContract('plan', plan);
  for (const override of [{ limits: '短样本' }, { confirmed: true }, { outputs: [] },
    { market: { ...plan.market, start: '2026-02-30' } },
    { market: { ...plan.market, start: '2026-12-03' } }]) {
    assert.throws(() => checkContract('plan', { ...plan, ...override }));
  }
});

test('snapshot distinguishes available quotes from loaded symbols', () => {
  const empty = { coverage: [], symbols: {}, asOf: null, source: null };
  checkContract('snapshot', empty);
  for (const override of [{ symbols: 0 }, { coverage: undefined }, { coverage: [{ symbol: '600000' }] }]) {
    assert.throws(() => checkContract('snapshot', { ...empty, ...override }));
  }
});

test('normalized results require consistent series, row counts and finite chart values', () => {
  const result = normaliseResult({ charts: [{ series: [{ name: '收益', x: ['12-01'], y: [1] }] }] });
  checkContract('result', result);
  for (const y of [[], [NaN], [Infinity], ['1']]) {
    assert.throws(() => checkContract('result', normaliseResult({ charts: [{ x: [0], y }] })));
  }
  assert.throws(() => checkContract('result', { ...result, tables: [{ rows: [], totalRows: 1, title: null }] }));
});
