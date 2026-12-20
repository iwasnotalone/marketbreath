import { expect, test, type Page } from '@playwright/test';

const today = '2026-12-18'; // Friday in Beijing
const at = (time: string) => `${today}T${time}+08:00`;
const history = (date: string, up: number) => ({
  date, up, down: 500 - up, total: 500, covered: 510, excluded: 10,
  sourceTime: `${date}T15:00:00+08:00`, collectedAt: `${date}T15:10:00+08:00`,
});
const tick = (time: string, up: number) => ({ time, up, down: 500 - up, flat: 10, sample: 510 });

async function openDashboard(page: Page, status: 'live' | 'closed' | 'stale') {
  const closed = status === 'closed';
  const asOf = at(closed ? '15:20:00' : '10:02:00');
  await page.clock.setFixedTime(new Date(asOf));
  const records = [history('2026-12-16', 201), history('2026-12-17', 222)];
  const ticks = [tick(closed ? '14:59:00' : '10:00:00', 301), tick(closed ? '15:00:00' : '10:01:00', 321)];
  await page.route('**/api/breadth/year', route => {
    const last = records.at(-1)!;
    return route.fulfill({ json: { records, metadata: {
      provider: 'akshare', source: 'AKShare', universeSize: 520, start: records[0].date,
      end: last.date, collectedAt: last.collectedAt, verification: { snapshotCompared: false, latestMatched: false },
    } } });
  });
  await page.route('**/api/index/csi-all-share', route => route.fulfill({ json: {
    records: records.map(({ date }) => ({ date, open: 100, close: 101, low: 99, high: 102, volume: 1000 })),
    metadata: { source: '中证全指' },
  } }));
  await page.route('**/api/breadth/intraday', route => route.fulfill({ json: {
    date: today, asOf, status, validUntil: at(closed ? '23:59:59' : '10:04:00'), records: ticks,
  } }));
  await page.goto('/');
  await expect(page.locator('.intraday-panel .id-meta strong')).toHaveAttribute('data-status', status);
  return { records, ticks };
}

async function expectDaily(page: Page, date: string, up: number) {
  const count = date === today ? 3 : 2;
  await expect(page.locator('.breadth-heading')).toContainText(`${count} 个交易日`);
  await expect(page.locator('.breadth-heading + .linked-range')).toContainText(`2026-12-16 — ${date}`);
  const cards = page.locator('.cards');
  await expect(cards).toContainText(date);
  await expect(cards.locator('.up .metric')).toHaveText(`${up}家`);
  await expect(cards.locator('.down .metric')).toHaveText(`${500 - up}家`);
  await expect(cards.locator('.flat .metric')).toHaveText('500家');
  const rows = page.locator('.details table tbody tr');
  await expect(rows).toHaveCount(count);
  await expect(rows.filter({ hasText: today })).toHaveCount(date === today ? 1 : 0);
  const cells = rows.first().locator('td');
  await expect(cells.nth(0)).toContainText(date);
  await expect(cells.nth(1)).toHaveText(String(up));
  await expect(cells.nth(2)).toHaveText(String(500 - up));
  await expect(cells.nth(3)).toHaveText('500');
}

test('交易日实时快照进入日线，刷新分时只更新当日一条', async ({ page }) => {
  const { ticks } = await openDashboard(page, 'live');
  await expectDaily(page, today, 321);
  ticks.push(tick('10:02:00', 345));
  await page.getByRole('button', { name: '刷新分时' }).click();
  await expectDaily(page, today, 345);
  await page.screenshot({ path: 'artifacts/daily-breadth.png', fullPage: true, animations: 'disabled' });
});

test('收盘后展示 15:00 盘后快照，主刷新后由同日 AKShare 取代', async ({ page }) => {
  const { records } = await openDashboard(page, 'closed');
  await expectDaily(page, today, 321);
  const daily = page.locator('.breadth-heading, .cards, .details table').getByText(/盘后快照/);
  await expect(daily.first()).toBeVisible();
  records.push(history(today, 412));
  await page.getByRole('button', { name: /刷新已采集数据/ }).click();
  await expectDaily(page, today, 412);
  await expect(daily).toHaveCount(0);
  await expect(page.locator('.intraday-panel .id-values')).toContainText('上涨 321');
});

test('同日 stale 快照不进入日线、统计卡或明细', async ({ page }) => {
  await openDashboard(page, 'stale');
  await expectDaily(page, '2026-12-17', 222);
});
