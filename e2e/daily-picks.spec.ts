import { expect, test, type Page } from '@playwright/test';

const latest = {
  id: 'late', date: '2025-06-06', at: '2025-06-06T06:30:00Z', mode: '1430',
  total: 5, valid: 4, count: 4, warnings: ['报价过期，已剔除一只'],
};
const previous = { ...latest, id: 'prior', date: '2025-06-05', at: '2025-06-05T07:00:00Z', mode: 'close', count: 1, warnings: [] };
const manual = { ...latest, id: 'new', mode: 'manual', count: 0, warnings: [] };
const signal = {
  code: '600001', name: '样本甲', strategy: 'trend', score: 91, amount: 1e8, quoteAt: latest.at,
  price: 10, stop: 9, target: 12, rr: 2, tradeScore: 82, streak: 2, times20: 4,
  reasons: ['突破平台'], version: 'v1', returns: { 1: 3, 3: -2 }, exitPct: null,
};
const items = [
  { ...signal, code: '600002', name: '样本乙', strategy: 'pullback', score: 74, amount: 3e8 },
  { ...signal, strategy: 'range', score: 70 }, signal,
  { ...signal, code: '600003', name: '样本丙', strategy: 'engulf', score: 80, amount: 2e8 },
];

async function checkWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await page.locator('.dp-board').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
}

for (const width of [1440, 375]) {
  test(`每日选股：导航、共振、排序、历史和管理员扫描 (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const scans: unknown[] = [];
    let busy = false;
    await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { nickname: '测试', role: 'admin' } } }));
    await page.route('**/api/daily-picks**', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/scan')) {
        scans.push([req.method(), req.headers()['x-app-request'], req.postDataJSON()]);
        busy = true;
        return route.fulfill({ status: 202, json: { busy } });
      }
      const old = url.searchParams.get('id') === previous.id;
      const done = scans.length && !busy;
      return route.fulfill({ json: {
        runs: done ? [manual, latest, previous] : [latest, previous], busy,
        run: old ? previous : done ? manual : latest,
        items: old ? [{ ...signal, name: '历史样本', quoteAt: previous.at }] : done ? [] : items,
        stats: old ? [{ strategy: 'trend', n: 4, winRate: 75, payoff: 2, expectancy: 1 }] : [],
      } });
    });
    await page.goto('/');
    if (width === 375) await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('link', { name: '每日选股' }).click();
    await expect(page).toHaveURL(/\/daily-picks$/);
    await expect(page.getByRole('heading', { name: '每日选股' })).toBeVisible();
    const names = page.locator('article h2');
    await expect(names).toHaveText(['样本甲', '样本丙', '样本乙']);
    await expect(page.getByRole('button', {name:'震荡低吸'})).toBeVisible();
    if (width === 375) {
      await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
      await expect.poll(()=>page.evaluate(()=>document.querySelector('article:last-child')!.getBoundingClientRect().bottom <= document.querySelector('.app-nav')!.getBoundingClientRect().top)).toBe(true);
      await page.evaluate(()=>window.scrollTo(0,0));
    }
    await expect(page.getByText('2 策略共振')).toBeVisible();
    await expect(page.locator('main strong').first()).toHaveText('2025-06-06 14:30:00 · 尾盘');
    await page.getByText(/数据提示/).click();
    await expect(page.getByText(latest.warnings[0])).toBeVisible();
    const first = page.getByRole('article').first();
    await expect(first).toContainText('风险 10.00%');
    await expect(first).toContainText('空间 20.00%');
    await expect(first.locator('.dp-returns').first().locator('b')).toHaveText(['3.00%', '-2.00%', '—', '—', '—']);
    await first.locator('summary').first().click();
    await expect(first.locator('details').first()).toContainText('突破平台');
    await checkWidth(page);
    await page.screenshot({ path: info.outputPath('candidates.png'), fullPage: true });
    const sort = page.getByLabel('排序');
    await sort.selectOption('amount');
    await expect(names).toHaveText(['样本乙', '样本丙', '样本甲']);
    await sort.selectOption('score');
    await expect(names).toHaveText(['样本甲', '样本丙', '样本乙']);
    for (const [tab, name] of [['主升浪', '样本甲'], ['震荡低吸', '样本甲'], ['突破回踩', '样本乙'], ['小阳反包', '样本丙'], ['共振', '样本甲']]) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await expect(names).toHaveText([name]);
      await expect(page.locator('article .dp-signal')).toHaveCount(tab === '共振' ? 2 : 1);
    }
    await page.getByRole('button', { name: '综合', exact: true }).click();
    const history = page.getByLabel('历史批次');
    await history.selectOption(previous.id);
    await expect(names).toHaveText(['历史样本']);
    await expect(page.getByText(/胜率 75.00%/)).toBeVisible();
    await checkWidth(page);
    const scan = page.getByRole('button', { name: '手动扫描' });
    await scan.click();
    await expect(history).toHaveValue('');
    await expect(page.getByText(/扫描中/)).toBeVisible();
    await expect(scan).toBeDisabled();
    busy = false;
    await expect(page.getByText('本批次无股票入选')).toBeVisible({ timeout: 8000 });
    await expect(scan).toBeEnabled();
    expect(scans).toEqual([['POST', 'stock-web', {}]]);
    expect(errors).toEqual([]);
  });
}

test('普通用户可查看空记录，不显示扫描入口', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { nickname: '访客', role: 'user' } } }));
  await page.route('**/api/daily-picks**', route => route.fulfill({ json: { runs: [], run: null, items: [], stats: [], busy: false } }));
  await page.goto('/');
  await page.getByRole('link', { name: '每日选股' }).click();
  await expect(page.getByText(/暂无扫描记录/)).toBeVisible();
  await expect(page.getByRole('button', { name: '手动扫描' })).toHaveCount(0);
});