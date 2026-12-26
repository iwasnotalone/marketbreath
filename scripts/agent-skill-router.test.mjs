import test from 'node:test';
import assert from 'node:assert/strict';
import { routeSkills } from './agent-skill-router.mjs';

const verify = 'verification-before-completion';
const tdd = 'test-driven-development';

test('documentation overrides fix intent and high-risk hints', () => {
  assert.deepEqual(routeSkills('fix billing', ['docs/auth.md'], { level: 'L' }), {
    level: 'S', kind: 'docs', skills: [verify], critical: false, debug: false,
  });
});

test('tiny visual changes only verify', () => {
  for (const [title, files] of [['调整按钮间距', []], ['change padding', ['src/App.tsx']], ['billing', ['src/Billing.css']]]) {
    assert.deepEqual(routeSkills(title, files), { level: 'S', kind: 'ui-small', skills: [verify], critical: false, debug: false });
  }
});

test('fixes require diagnosis before regression tests', () => {
  for (const title of ['修复加载失败', 'fix: crash', 'BUG: stale state']) {
    const result = routeSkills(title, ['src/App.tsx']);
    assert.equal(result.kind, 'bugfix');
    assert.equal(result.debug, true);
    assert.deepEqual(result.skills, ['systematic-debugging', tdd, verify]);
  }
});

test('production overrides cosmetic intent, including mixed Windows paths', () => {
  for (const path of ['server\\platform\\auth.mjs', 'server/billing.mjs', 'server/orders/create.ts',
    'server/account-isolation.js', 'scripts/daily_picks.py', 'server/trading-rules.ts',
    'scripts/ai_backtest_worker.py', 'scripts/quant_engine.py', 'server/modules/strategy/ai-strategy-compiler.ts']) {
    const result = routeSkills('更新文档和样式', ['README.md', path, 'src/App.css'], { level: 'S' });
    assert.equal(result.critical, true, path);
    assert.ok(result.skills.includes(tdd));
    assert.notEqual(result.level, 'S');
  }
});

test('tests and presentation do not confer business risk', () => {
  for (const path of ['server/auth.test.mjs', 'scripts/test_daily_picks.py', 'tests/orders.js',
    'e2e/billing.spec.ts', 'src/pages/BacktestPage.tsx', 'src/auth.scss', 'server/author.mjs']) {
    const result = routeSkills('调整计费', [path], { modules: ['auth-billing'] });
    assert.equal(result.critical, false, path);
    assert.ok(!result.skills.includes(tdd));
  }
});

test('intent before changes, impact and review after changes', () => {
  assert.equal(routeSkills('修复账号隔离').critical, true);
  assert.equal(routeSkills('fix README typo').debug, false);
  assert.equal(routeSkills('maintenance').kind, 'task');
  assert.equal(routeSkills('新增导出').kind, 'feature');
  assert.equal(routeSkills('设计跨模块新架构').level, 'L');
  const result = routeSkills('review and refactor', ['server/orders.ts'], { level: 'XL' });
  assert.equal(result.kind, 'refactor');
  assert.equal(result.level, 'XL');
  assert.deepEqual(result.skills, ['brainstorming', 'writing-plans', tdd, 'requesting-code-review', verify]);
});

test('adding tests alone is not implementing a feature', () => {
  assert.deepEqual(routeSkills('新增订单测试', ['server/orders.test.mjs']).skills, [verify]);
  assert.equal(routeSkills('调整每日选股按钮颜色').kind, 'ui-small');
  assert.equal(routeSkills('设计新的交易系统').level, 'L');
  assert.equal(routeSkills('修复订单', ['server/orders.mjs']).skills.filter(s => s === tdd).length, 1);
});
