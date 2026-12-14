/// <reference types="node" />
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const endpoint = '/api/research/shape-pool';
const defaults = {
  symbol: '603893', days: 100, mode: 'logic', stage: 'any',
  minTouches: 2, maxDrift: 15, edge: 20, limit: 20,
};
type Item = { symbol: string; stage: string; position: number; series: number[]; close: number };

async function checkWidth(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function scan(page: Page, stage: 'any' | 'lower') {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST',
      { timeout: 90_000 }),
    page.getByRole('button', { name: '扫描股票池', exact: true }).click(),
  ]);
  expect(response.request().postDataJSON()).toEqual({ ...defaults, stage });
  expect(response.status(), response.ok() ? undefined : await response.text()).toBe(200);
  const { reference, results, dates, start, asOf, covered, universe, matched, requestedDays, days, warnings } = await response.json();
  expect(reference.symbol).toBe(defaults.symbol);
  // 原型停牌时窗口只能缩短到缺口之后，且必须在 warnings 里说明；绝不左移或补数据。
  expect(requestedDays).toBe(defaults.days);
  expect(days).toBeLessThanOrEqual(defaults.days);
  expect(days).toBeGreaterThanOrEqual(30);
  if (days !== defaults.days) expect(warnings.join()).toContain('缩短');
  expect(dates).toHaveLength(days);
  expect(dates[0]).toBe(start);
  expect(dates.at(-1)).toBe(asOf);
  expect(universe).toBeGreaterThanOrEqual(covered);
  expect(covered).toBeGreaterThanOrEqual(matched);
  expect(results.length).toBeGreaterThan(0);
  expect(results.length).toBeLessThanOrEqual(defaults.limit);
  for (const item of [reference, ...results]) {
    expect(item.series).toHaveLength(dates.length);
    expect(item.series.at(-1)).toBeCloseTo(item.close, 4);
  }
  const symbols = results.map((item: Item) => {
    if (stage === 'lower') {
      expect(item.stage).toBe('lower');
      expect(item.position).toBeLessThanOrEqual(defaults.edge);
    }
    return item.symbol;
  });
  expect(symbols).not.toContain(reference.symbol);
  await expect(page.getByRole('heading', { level: 2, name: '相似股票池', exact: true })).toBeVisible();
  const candidates = page.getByTestId('shape-results').locator('button[data-symbol]');
  await expect.poll(() => candidates.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-symbol')))).toEqual(symbols);
  return candidates;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`真实缓存：按阶段以形选股、叠图及策略草稿不自动提交 (${viewport.width})`, async ({ page }) => {
    test.skip(process.env.SHAPE_LIVE_TEST !== '1', '需要本地真实行情缓存');
    test.setTimeout(220_000);
    await page.setViewportSize(viewport);
    // Only the real scan may write. Block model requests even if auto-submit regresses.
    const unexpected: string[] = [];
    await page.route('**/api/**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' || (request.method() === 'POST' && path === endpoint)) return route.continue();
      unexpected.push(`${request.method()} ${path}`);
      return route.abort();
    });
    await page.goto('/analysis?lab=reverse');
    await page.getByRole('button', { name: '以形选股', exact: true }).click();
    const stage = page.locator('select[aria-label="所处阶段"]');
    await expect(stage).toHaveValue('any');
    await checkWidth(page);
    await scan(page, 'any');
    await stage.selectOption('lower');
    const candidates = await scan(page, 'lower');
    const selected = candidates.last();
    const symbol = await selected.getAttribute('data-symbol');
    expect(symbol).toMatch(/^\d{6}$/);
    await selected.click();
    const chart = page.locator('svg[role="img"]').filter({ has: page.locator('polyline, path') });
    await expect(chart).toBeVisible();
    await expect.poll(() => chart.locator('polyline, path').count()).toBeGreaterThanOrEqual(2);
    await checkWidth(page);
    await page.screenshot({ path: `artifacts/shape-${viewport.width}.png`, fullPage: true });
    await page.getByRole('button', { name: '生成策略草稿', exact: true }).click();
    await expect(page).toHaveURL(/\/ai-strategies(?:[?#]|$)/);
    const description = page.getByLabel('策略描述');
    await expect(description).toBeEditable();
    await expect(description).toHaveValue(new RegExp(symbol!));
    await checkWidth(page);
    expect(unexpected).toEqual([]);
  });
}
