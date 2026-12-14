import { expect, test, type Page } from '@playwright/test';

const endpoint = '/api/breadth/intraday';
const isIntraday = (url: URL) => url.pathname === endpoint;
declare const process: { env: { INTRADAY_LIVE_TEST?: string } };
const live = process.env.INTRADAY_LIVE_TEST === '1';

async function openOffline(page: Page) {
  // Keep failing through StrictMode remounts and any automatic retries.
  await page.route(isIntraday, route => route.abort('internetdisconnected'));
  const failed = page.waitForEvent('requestfailed', {
    predicate: request => isIntraday(new URL(request.url())) && request.method() === 'GET'
      && !request.failure()?.errorText.includes('ABORTED'),
  });
  await page.goto('/');
  await failed;
  const panel = page.locator('section.intraday-panel');
  await expect(panel.locator('h2')).toHaveText('盘中涨跌家数');
  await expect(panel).toContainText(/失败|不可用|暂[无未]|无法|异常|重试|网络|Failed to fetch|Load failed|NetworkError/i);
  const chart = panel.locator('svg[role="img"]');
  await expect(chart).toHaveCount(0);
  const refresh = panel.getByRole('button', { name: '刷新分时' });
  await expect(refresh).toBeEnabled();
  await page.unroute(isIntraday);
  return { panel, chart, refresh };
}

test('断网后刷新分时，503 显示错误且不绘制替代行情', async ({ page }) => {
  const { panel, chart, refresh } = await openOffline(page);
  const error = '分时数据源暂不可用（503）';
  await page.route(isIntraday, route => route.fulfill({ status: 503, json: { error } }));
  const retry = page.waitForResponse(response => isIntraday(new URL(response.url())));
  await refresh.click();
  expect((await retry).status()).toBe(503);
  await expect(panel).toContainText(error);
  await expect(chart).toHaveCount(0);
  await expect(refresh).toBeEnabled();
});

test('固定快照默认绘制双曲线并在缺失分钟断开', async ({ page }) => {
  const now = Date.now();
  const date = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  await page.route(isIntraday, route => route.fulfill({ json: {
    date, asOf: new Date(now).toISOString(), validUntil: new Date(now + 60000).toISOString(), status: 'closed',
    records: [
      { time: '09:31:36', up: 100, down: 120, flat: 10, sample: 230 },
      { time: '09:32:24', up: 110, down: 110, flat: 10, sample: 230 },
      { time: '09:35:19', up: 130, down: 90, flat: 10, sample: 230 },
    ],
  } }));
  await page.goto('/');
  const panel = page.locator('.intraday-panel');
  const chart = panel.getByRole('img', { name: /盘中涨跌家数分时图/ });
  await expect(chart).toBeVisible();
  await expect(panel.locator('.id-values')).toContainText('上涨 130');
  await expect(panel.locator('.id-values')).toContainText('下跌 90');
  await expect(chart.locator('.id-up polyline')).toHaveCount(1);
  await expect(chart.locator('.id-down polyline')).toHaveCount(1);
  await expect(chart.locator('.id-up circle')).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await chart.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(panel.locator('.id-values')).toContainText('上涨 110');
});

const zonedIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

for (const width of [390, 1440]) {
  test(`真实分时恢复后图表与同一响应对齐（${width}px）`, async ({ page }) => {
    test.skip(!live, '设置 INTRADAY_LIVE_TEST=1 启用真实行情');
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const { panel, chart, refresh } = await openOffline(page);
    // The abort handler has been removed. Inspect the browser's own GET, not a second snapshot.
    const pending = page.waitForResponse(response => isIntraday(new URL(response.url())), { timeout: 60_000 });
    await refresh.click();
    const response = await pending;
    expect(response.request().method()).toBe('GET');
    expect(response.status()).toBe(200);
    const { date, asOf, validUntil, status, records } = await response.json();
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
    for (const timestamp of [asOf, validUntil]) {
      expect(timestamp).toMatch(zonedIso);
      expect(Number.isFinite(Date.parse(timestamp))).toBe(true);
    }
    expect(['live', 'break', 'closed', 'stale']).toContain(status);
    expect(Array.isArray(records)).toBe(true);
    expect(records.length).toBeGreaterThan(0);
    let previous = '';
    for (const { time, up, down, flat, sample } of records) {
      expect(time).toMatch(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/);
      expect(time > previous, `${previous} → ${time}`).toBe(true);
      previous = time;
      expect([up, down, flat, sample].every(n => Number.isSafeInteger(n) && n >= 0)).toBe(true);
      expect(sample).toBeGreaterThan(0);
      expect(up + down + flat, time).toBe(sample);
    }
    await expect(chart).toBeVisible();
    const latest = records.at(-1);
    const summary = () => panel.evaluate(el => (el as HTMLElement).innerText.replace(/[,，\s]/g, ''));
    for (const [label, count] of [['上涨', latest.up], ['下跌', latest.down]]) {
      await expect.poll(summary).toMatch(new RegExp(`${label}[^0-9]{0,8}${count}(?![0-9])`));
    }
    await expect(panel).toContainText(latest.time.slice(0, 5));
    await panel.scrollIntoViewIfNeeded();
    expect(await panel.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= -1 && rect.right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
    })).toBe(true);
    await page.screenshot({ path: `artifacts/intraday-${width}.png`, animations: 'disabled' });
  });
}
