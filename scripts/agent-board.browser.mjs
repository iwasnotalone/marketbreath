import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boardCommand } from './agent-board.mjs';

test('offline task board search, combined filters and detail view at desktop and mobile sizes', async t => {
  const runtime = mkdtempSync(join(tmpdir(), 'board-browser-'));
  t.after(() => rmSync(runtime, { recursive:true }));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline:true });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const tasks = [
    { id:'TASK-001', title:'开发', status:'DONE', role:'frontend' },
    { id:'TASK-002', title:'复核', status:'REVIEW', role:'reviewer', review:{ note:'通过' } },
  ];
  const feedback = '</script><b>记录</b>';
  boardCommand('rate', ['TASK-002', '4', feedback], { runtime, tasks });
  boardCommand('dashboard', [], { runtime, tasks });
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height:780 });
    await page.goto(pathToFileURL(join(runtime, 'dashboard.html')).href);
    assert.equal(await page.locator('#tasks button').count(), 2);
    await page.locator('#role').selectOption('reviewer');
    await page.locator('#state').selectOption('DONE');
    assert.match(await page.locator('#tasks').innerText(), /没有符合/);
    await page.locator('#state').selectOption('REVIEW');
    await page.locator('input').fill('开发');
    assert.equal(await page.locator('#tasks button').count(), 0);
    await page.locator('input').fill('task-002');
    await page.locator('#tasks button').click();
    const detail = await page.locator('dialog').innerText();
    assert.ok(detail.includes(feedback));
    assert.ok(detail.includes('通过'));
    await page.locator('#close').click();
    assert.ok(await page.locator('dialog').isHidden());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  assert.deepEqual(errors, []);
});
