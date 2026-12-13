import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

const cases = ['000001', '600519'].map(symbol => ({ symbol, date: '2026-10-12' }));
const viewports = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

async function fillExample(page: Page) {
  await page.goto('/analysis?lab=reverse');
  await expect(page.getByRole('heading', { level: 1, name: 'AI 量化研究室', exact: true })).toBeVisible();
  const input = page.locator('textarea[aria-label="观察案例"]');
  await expect(input).toBeEditable();
  await page.getByRole('button', { name: '填入示例', exact: true }).click();
  await expect(input).toHaveValue(cases.map(({ symbol, date }) => `${symbol} ${date}`).join('\n'));
  const start = page.getByRole('button', { name: '开始研究', exact: true });
  await expect(start).toBeVisible();
  await expect(start).toBeEnabled();
  return start;
}

async function checkWidth(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [name, viewport] of Object.entries(viewports)) {
  test(`反向研究入口与示例无横向溢出 (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const requests: string[] = [];
    await page.route('**/api/research/reverse-study', route => {
      requests.push(route.request().method());
      return route.abort();
    });
    const start = await fillExample(page);
    await checkWidth(page);
    await page.screenshot({path:`artifacts/reverse-${name}-input.png`,fullPage:true});
    await start.click({ trial: true });
    expect(requests).toEqual([]);
  });
}

test('真实缓存：双端特征对比，讨论只预填分析草稿', async ({ page }) => {
  test.skip(process.env.REVERSE_LIVE_TEST !== '1', '需要本地真实行情缓存');
  test.setTimeout(120_000);
  const sends: string[] = [];
  await page.route('**/api/research/chat', route => {
    sends.push(route.request().method());
    return route.abort();
  });
  await page.setViewportSize(viewports.desktop);
  const start = await fillExample(page);
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/research/reverse-study' && r.request().method() === 'POST', { timeout: 90_000 }),
    start.click(),
  ]);
  expect(response.request().postDataJSON()).toEqual({ cases, horizon: 10, threshold: 5 });
  expect(response.status()).toBe(200);
  const { samples, features } = await response.json();
  expect(samples).toMatchObject(cases);
  expect(features.length).toBeGreaterThan(0);
  for (const sample of samples) {
    expect(Date.parse(sample.endDate)).toBeGreaterThan(Date.parse(sample.date));
    expect(sample.features).toHaveLength(features.length);
    expect(sample.features.every(Number.isFinite)).toBe(true);
  }
  const discuss = page.getByRole('button', { name: '与 AI 讨论', exact: true });
  for (const viewport of Object.values(viewports)) {
    await page.setViewportSize(viewport);
    await expect(page.getByRole('heading', { level: 2, name: '特征对比', exact: true })).toBeVisible();
    await expect(page.getByText(features[0].label).first()).toBeVisible();
    await expect(discuss).toBeVisible();
    await expect(page.getByText(/振幅.*均为正/)).toHaveCount(0);
    await page.screenshot({path:`artifacts/reverse-${viewport.width}.png`,fullPage:true});
    await checkWidth(page);
  }
  await discuss.click();
  await expect(page).toHaveURL(url => url.pathname === '/analysis' && url.searchParams.get('lab') !== 'reverse');
  const draft = page.getByLabel('聊天消息', { exact: true });
  await expect(draft).toBeVisible();
  for (const { symbol } of cases) await expect(draft).toHaveValue(new RegExp(symbol));
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
  expect(sends).toEqual([]);
});
