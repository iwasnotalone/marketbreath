import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardCommand, boardReport } from './agent-board.mjs';

function fixture(t) {
  const runtime = mkdtempSync(join(tmpdir(), 'board-test-'));
  t.after(() => rmSync(runtime, { recursive: true }));
  const tasks = [
    { id:'TASK-001', status:'DONE', attempts:2 },
    { id:'TASK-002', status:'RUNNING', workspace:{ branch:'dev', env:{ value:'private' } } },
  ];
  return { runtime, tasks };
}

test('latest task totals survive feedback edits and distinguish zero from unknown', t => {
  const ctx = fixture(t);
  const report = () => boardReport(ctx.runtime, ctx.tasks);
  const rate = (...args) => boardCommand('rate', ['TASK-001', ...args], ctx);
  assert.equal(report().summary.tokens.total, null);
  rate('4', 'review', '--tokens', '240', '--cost-usd', '0');
  rate('5', 'updated', '--tokens', '250');
  const { summary, tasks } = report();
  assert.deepEqual(summary.tokens, { total:250, recorded:1 });
  assert.deepEqual(summary.costUsd, { total:0, recorded:1 });
  assert.equal(summary.averageScore, 5);
  assert.equal(summary.retries, 1);
  assert.equal(tasks[0].ratings.length, 2);
  assert.equal(tasks[1].costUsd, null);
  assert.equal(tasks[1].branch, 'dev');
  assert.ok(!JSON.stringify(tasks).includes('private'));
});

test('reject invalid rates and missing task IDs', t => {
  const ctx = fixture(t);
  for (const args of [['0', 'x'], ['4'], ['5', 'x', '--tokens', '0.2'], ['5', 'x', '--cost-usd', '-1']])
    assert.throws(() => boardCommand('rate', ['TASK-001', ...args], ctx));
  assert.throws(() => boardCommand('report', ['TASK-003'], ctx));
  assert.equal(boardReport(ctx.runtime, ctx.tasks).summary.rated, 0);
});

test('recover event timeline with diagnostics and calculate elapsed only with both endpoints', t => {
  const { runtime, tasks } = fixture(t);
  writeFileSync(join(runtime, 'events.jsonl'), [
    '{"id":"TASK-001","at":"2026-01-01T00:00:00Z","status":"RUNNING"}',
    '{"id":"TASK-001","at":"2026-01-01T00:00:05Z","status":"DONE"}',
    '{',
  ].join('\n'));
  const report = boardReport(runtime, tasks);
  assert.equal(report.warnings.length, 1);
  assert.equal(report.tasks[0].elapsedMs, 5000);
  assert.equal(report.tasks[1].elapsedMs, null);
});
