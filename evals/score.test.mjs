import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from './score.mjs';

const baseline = { prompts: { routing: 'old', script: 'old' }, results: [{ id: 'sample', score: 1 }] };
const sample = { id: 'sample', category: 'numeric', run() {} };

test('scores and prompt versions are independently compared with a previous report', async () => {
  const first = await evaluate([sample], baseline);
  assert.equal(first.ok, true);
  assert.deepEqual(first.changedPrompts, ['routing', 'script']);
  const failed = await evaluate([{ ...sample, run() { throw new Error('bad return'); } },
    { ...sample, id: 'new', category: 'behavior' }], first);
  assert.deepEqual(failed.scores, { overall: 0.5, behavior: 1, numeric: 0 });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.regressions, ['sample']);
  assert.deepEqual(failed.changedPrompts, []);
  assert.equal(failed.results[0].error, 'bad return');
});

test('removing a case cannot hide a regression', async () => {
  const report = await evaluate([{ ...sample, id: 'new' }], baseline);
  assert.equal(report.ok, false);
  assert.deepEqual(report.regressions, ['sample']);
  await assert.rejects(evaluate([sample], { ...baseline, results: [] }), /Empty baseline/);
});
