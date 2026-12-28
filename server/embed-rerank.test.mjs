import assert from 'node:assert/strict';
import test from 'node:test';
import { rerank, loadExtractor } from './modules/research/embedding.service.ts';

// Deterministic bag-of-words embedding over a tiny vocabulary, zero-padded to 512 dims,
// so cosine similarity is fully predictable and rank order is exact.
const VOCAB = ['茅台', '白酒', '宁德', '电池', '招商', '银行', '消费'];
function makeExtractor() {
  return async texts => {
    const list = Array.isArray(texts) ? texts : [texts];
    const data = new Float32Array(list.length * 512);
    list.forEach((text, r) => {
      VOCAB.forEach((word, d) => {
        if (text.includes(word)) data[r * 512 + d] = 1;
      });
    });
    return { dims: [list.length, 512], data };
  };
}

test('ranks candidates by cosine similarity, descending', async () => {
  const query = '白酒 消费';
  const candidates = [
    { content: '白酒 消费' },
    { content: '白酒 板块' },
    { content: '招商银行 银行' },
  ];
  const result = await rerank(query, candidates, makeExtractor());
  assert.deepEqual(
    result.map(r => r.index),
    [0, 1, 2],
  );
  // score strictly decreases: ~1.0 > ~0.707 > 0
  assert.ok(result[0].relevance_score > result[1].relevance_score);
  assert.ok(result[1].relevance_score > result[2].relevance_score);
  assert.ok(Math.abs(result[0].relevance_score - 1) < 1e-9);
  assert.equal(result[2].relevance_score, 0);
});

test('relevance_score is a finite float in 0..1 for every candidate', async () => {
  const query = '宁德 电池 成长';
  const candidates = [
    { content: '宁德时代 电池' },
    { content: '茅台 白酒' },
    { content: '宁德时代' },
    { content: '无关 文本' },
  ];
  const result = await rerank(query, candidates, makeExtractor());
  assert.equal(result.length, candidates.length);
  for (const r of result) {
    assert.equal(typeof r.relevance_score, 'number');
    assert.ok(Number.isFinite(r.relevance_score));
    assert.ok(r.relevance_score >= 0 && r.relevance_score <= 1);
  }
  // Every original index is present exactly once.
  assert.deepEqual(
    result.map(r => r.index).sort((a, b) => a - b),
    [0, 1, 2, 3],
  );
});

test('empty (or absent) candidates yield [] without calling the extractor', async () => {
  let called = 0;
  const spy = async texts => {
    called++;
    return { dims: [1, 512], data: new Float32Array(512) };
  };
  assert.deepEqual(await rerank('query', [], spy), []);
  assert.deepEqual(await rerank('query', undefined, spy), []);
  assert.equal(called, 0);
});

test('a failing extractor rejects so the caller can fall back', async () => {
  const failing = async () => {
    throw new Error('model unavailable');
  };
  await assert.rejects(
    rerank('query', [{ content: 'x' }], failing),
    /model unavailable/,
  );
});

test('module loads without @xenova/transformers installed (lazy dependency)', async () => {
  // Importing embedding.service.ts at the top of this file already succeeded without the
  // package present; loading the extractor is the only step that touches it.
  assert.equal(typeof rerank, 'function');
  assert.equal(typeof loadExtractor, 'function');
  await assert.rejects(loadExtractor(), /transformers|Cannot find/i);
});
