import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from './agent-impact.mjs';
import { planTask } from './agent-team.mjs';

const team = (title, files = []) => planTask({ title, files, impact: plan(title, files) });
const roles = tasks => tasks.map(task => task.role);

test('documentation, presentation and local changes stay solo', () => {
  for (const [title, files, level] of [
    ['计费文档', ['docs/billing.md'], 'S'],
    ['登录按钮颜色', ['src/pages/AuthPage.tsx'], 'S'],
    ['成交按钮颜色', ['src/pages/Trade.css'], 'S'],
    ['看板提示', ['src/components/BreadthChart.tsx'], 'M']
  ]) {
    const result = team(title, files);
    assert.equal(result.level, level);
    assert.equal(result.mode, 'solo');
    assert.deepEqual(result.afterImplementation, []);
  }
});

test('transaction logic outranks a visual keyword', () => {
  for (const paths of [[], ['src/pages/Trade.tsx']]) {
    const result = team('新增资金划转按钮及成交确认逻辑', paths);
    assert.equal(result.mode, 'parallel');
    assert.deepEqual(roles(result.afterImplementation), ['reviewer', 'qa']);
  }
});

test('same product across three layers requires separate roles and fresh checks', () => {
  const result = team('广度', ['src/components/BreadthChart.tsx', 'server\\modules\\breadth\\data.ts', 'scripts/collect_month.py', 'README.md']);
  assert.equal(result.mode, 'parallel');
  assert.deepEqual(roles(result.implementation), ['frontend', 'backend', 'quant']);
  assert.deepEqual(roles(result.afterImplementation), ['reviewer', 'qa']);
  for (const task of [...result.implementation, ...result.afterImplementation]) {
    assert.equal(task.fork_turns, 'none');
    assert.ok(task.returnTokens <= 500);
  }
});

test('risk in the title or a path upgrades even one file', () => {
  for (const [title, file] of [['未来数据', 'scripts/collect_month.py'], ['调整', 'server/modules/breadth/settlement.ts'], ['调整', 'server/platform/auth.mjs']]) {
    const result = team(title, [file]);
    assert.equal(result.level, 'L');
    assert.equal(result.implementation[0].tier, '强推理');
    assert.equal(result.afterImplementation[0].tier, '强推理');
  }
});

test('title-only estimates are provisional despite broad impact fallback', () => {
  assert.equal(team('修复前端提示').level, 'M');
  assert.equal(team('待确认').provisional, true);
  assert.deepEqual(roles(team('前后端和量化联调').implementation), ['frontend', 'backend', 'quant']);
  assert.equal(team('修复资金结算').mode, 'parallel');
  assert.equal(team('修改按钮权限校验', ['src/pages/AuthPage.tsx']).level, 'L');
  assert.deepEqual(roles(team('fix billing bug').implementation), ['backend']);
});
