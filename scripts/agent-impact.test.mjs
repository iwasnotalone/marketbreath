import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { plan } from './agent-impact.mjs';

test('documentation changes never run product tests', () => {
  const result = plan('每日选股文档', ['README.md', 'docs/notes.md']);
  assert.deepEqual(result.commands, [['git', 'diff', '--check', 'HEAD']]);
  assert.equal(result.level, 'S');
});

const browser = ['node', 'node_modules/@playwright/test/cli.js', 'test'];
test('changed browser specs are selected directly', () => {
  for (const name of ['admin','chat','lab']) {
    const file = `e2e/${name}.spec.ts`;
    assert.deepEqual(plan('', [file]).commands.filter(c => c[1] === browser[1]), [[...browser, file]]);
  }
});
test('titles guide context but only changed files select tests', () => {
  const result = plan('每日选股', ['scripts/agent-coordinator.mjs']);
  assert.ok(result.context.includes('server/modules/daily-picks/daily-picks.controller.ts'));
  assert.ok(plan('计费', []).context.includes('server/modules/billing/billing.controller.ts'));
  assert.deepEqual(result.commands, [['npm', 'run', 'test:agents']]);
});

test('UI selects local offline specs once per module', () => {
  for (const [file, spec] of [
    ['src\\pages\\DailyPicksPage.tsx', 'daily-picks'], ['src/breadth.css', 'dashboard'],
    ['src/pages/AiStrategyPage.tsx', 'ai-strategy'], ['src/auth.tsx', 'auth'], ['src/credits.css', 'credits']
  ]) {
    const result = plan('', [file, file]);
    assert.deepEqual(result.commands.filter(c => c[1] === browser[1]), [[...browser, `e2e/${spec}.spec.ts`]]);
    for (const path of [...result.context, ...result.commands.flat().filter(x => /^(server|e2e)\//.test(x))]) {
      assert.ok(existsSync(new URL('../' + path, import.meta.url)), path);
    }
  }
});

test('unknown or shared paths cannot narrow verification or inject arguments', () => {
  for (const file of ['src/main.tsx', 'package.json', 'docs/../unsafe;cmd', 'server/index.mjs']) {
    const {commands} = plan('广度', [file, 'scripts/daily_rules.py']);
    assert.ok(commands.some(c => c.join(' ') === 'npm run verify'));
    assert.ok(!commands.flat().includes(file));
  }
});

test('sensitive paths and titles raise risk; backend tests do not launch browsers', () => {
  for (const file of ['server/platform/auth.mjs', 'server/platform/billing-routes.mjs']) {
    const result = plan('', [file]);
    assert.ok(['L','XL'].includes(result.level));
    assert.ok(result.commands.flat().includes('server/modules/billing/tests/billing.test.mjs'));
    assert.ok(!result.commands.flat().includes(browser[1]));
  }
  assert.ok(['L','XL'].includes(plan('登录权限与计费', []).level));
});

test('select Python suites for changed calculations', () => {
  const {commands} = plan('文档', ['scripts/daily_rules.py', 'scripts/collect_month.py']);
  for (const pattern of ['test_daily_*.py', 'test_collect*.py']) assert.ok(commands.flat().includes(pattern));
});

test('feature components use their own browser coverage even with shared backend changes', () => {
  for (const [file, spec] of [['CreditBalance', 'credits'], ['AiBacktestChart', 'ai-chart'], ['IntradayBreadth', 'intraday']]) {
    const result = plan('', [`src/components/${file}.tsx`, 'server/index.mjs']);
    assert.deepEqual(result.commands.filter(c => c[1] === browser[1]), [[...browser, `e2e/${spec}.spec.ts`]]);
  }
});
