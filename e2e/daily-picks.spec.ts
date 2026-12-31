import { expect, test, type Page } from '@playwright/test';

const latest = {
  id: 'late', date: '2025-06-06', at: '2025-06-06T06:30:00Z', mode: '1430',
  total: 5, valid: 4, count: 4, warnings: ['报价过期，已剔除一只'],
};
const previous = { ...latest, id: 'prior', date: '2025-06-05', at: '2025-06-05T07:00:00Z', mode: 'close', count: 1, warnings: [] };
const manual = { ...latest, id: 'new', mode: 'manual', count: 0, warnings: [] };
const realtime = { ...latest, id: 'rt', mode: 'now', count: 1, warnings: [] };
const signal = {
  code: '600001', name: '样本甲', strategy: 'trend', score: 91, amount: 1e8, quoteAt: latest.at,
  price: 10, stop: 9, target: 12, rr: 2, tradeScore: 82, streak: 2, times20: 4,
  reasons: ['突破平台'], version: 'v1', returns: { 1: 3, 3: -2 }, exitPct: null,
};
const items = [
  { ...signal, code: '600002', name: '样本乙', changePct: -1.2, strategy: 'pullback', score: 74, amount: 3e8 },
  { ...signal, strategy: 'range', score: 70 }, signal,
  { ...signal, code: '600003', name: '样本丙', changePct: 2.3456, strategy: 'engulf', score: 80, amount: 2e8 },
];
const realtimeItem = { ...signal, code: '600004', name: '实时样本', strategy: 'engulf', score: 88, amount: 5e8, version: 'engulf-yesterday-1.0' };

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
    await page.route('**/api/daily-picks**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/bars')) {
        const bars = url.searchParams.get('id') === latest.id && url.searchParams.get('code') === '600002'
          ? [9,11].map((open,i)=>({date:'2025-06-0'+(5+i),open,close:10,high:12,low:8,volume:10000,amount:100000})) : [];
        return route.fulfill({json:{bars}});
      }
      if (url.pathname.endsWith('/scan')) {
        scans.push([req.method(), req.headers()['x-app-request'], req.postDataJSON()]);
        busy = true;
        await new Promise(resolve => setTimeout(resolve, 1000));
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
    const rows = page.locator('table.dp-table tbody tr.dp-pick-row');
    const names = rows.locator('.dp-stock strong');
    await expect(names).toHaveText(['样本乙', '样本丙', '样本甲']);
    await expect(page.locator('.dp-table th:nth-child(-n+4)')).toHaveText(['股票','参考价','今日涨跌幅',/成交额/]);
    const changes = rows.locator('td:nth-child(3)');
    await expect(changes).toHaveText(['-1.20%', '+2.35%', '—']);
    await expect(changes.first()).toHaveClass('dp-down');
    await expect(changes.nth(1)).toHaveClass('dp-up');
    await names.first().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const chart = page.getByRole('region',{name:/日 K 线/});
    await expect(chart).toContainText('样本乙');
    await expect(chart).toContainText('盘中');
    await expect(chart.locator('canvas').first()).toBeVisible();
    expect(await chart.evaluate(el=>el.scrollWidth<=el.clientWidth && el.clientWidth<=window.innerWidth)).toBe(true);
    await expect(rows.first().locator('.dp-stock')).toHaveAttribute('aria-pressed','true');
    const table = page.locator('.dp-table-wrap');
    const box = (await table.boundingBox())!;
    const panel = (await chart.boundingBox())!;
    if (width===375) expect(panel.y+panel.height).toBeLessThanOrEqual(box.y);
    else expect(panel.x).toBeGreaterThanOrEqual(box.x+box.width);
    await table.evaluate(el=>{el.scrollLeft=350});
    await expect(rows.nth(1).locator('small')).toBeInViewport();
    await rows.nth(1).locator('small').click();
    await expect(chart).toContainText('样本丙');
    await expect(rows.first().locator('.dp-stock')).toHaveAttribute('aria-pressed','false');
    await expect(chart).toContainText('暂无日 K 快照');
    await chart.getByRole('button',{name:'关闭'}).click();
    await expect(chart).toHaveCount(0);
    await table.evaluate(el=>{el.scrollLeft=0});
    await expect(page.getByText(/新批次剔除/)).toContainText('成交额至少 3 亿元');
    await expect(page.locator('th[aria-sort="descending"] button')).toContainText('成交额');
    await expect(page.getByRole('button', {name:'震荡低吸'})).toBeVisible();
    if (width === 375) {
      await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
      await expect.poll(()=>page.evaluate(()=>document.querySelector('table.dp-table tbody tr:last-child')!.getBoundingClientRect().bottom <= document.querySelector('.app-nav')!.getBoundingClientRect().top)).toBe(true);
      await page.evaluate(()=>window.scrollTo(0,0));
    }
    await expect(page.getByText('2 策略共振')).toBeVisible();
    await expect(page.locator('main strong').first()).toHaveText('2025-06-06 14:30:00 · 尾盘');
    const first = rows.first();
    await expect(first).toContainText('3.00 亿');
    await first.getByRole('button', {name:'展开样本乙详情'}).click();
    const detail = page.locator('tr.dp-detail-row').first();
    await expect(detail).toContainText('风险 10.00%');
    await expect(detail).toContainText('空间 20.00%');
    await expect(detail.locator('.dp-returns').first().locator('b')).toHaveText(['3.00%', '-2.00%', '—', '—', '—']);
    await detail.locator('summary').first().click();
    await expect(detail.locator('details').first()).toContainText('突破平台');
    await checkWidth(page);
    await page.screenshot({ path: info.outputPath('candidates.png'), fullPage: true });
    await page.getByRole('button', {name:'按评分排序', exact:true}).click();
    await expect(names).toHaveText(['样本甲', '样本丙', '样本乙']);
    await page.getByRole('button', {name:'按评分排序', exact:true}).click();
    await expect(names).toHaveText(['样本乙', '样本丙', '样本甲']);
    await page.getByRole('button', {name:'按成交额排序', exact:true}).click();
    await expect(names).toHaveText(['样本乙', '样本丙', '样本甲']);
    await page.getByRole('button', {name:'按成交额排序', exact:true}).click();
    await expect(names).toHaveText(['样本甲', '样本丙', '样本乙']);
    await page.getByRole('button', {name:'按成交额排序', exact:true}).click();
    const sortChange = page.getByRole('button', { name:'按今日涨跌幅排序' });
    await sortChange.click();
    await expect(names).toHaveText(['样本丙', '样本乙', '样本甲']);
    await sortChange.click();
    await expect(names).toHaveText(['样本乙', '样本丙', '样本甲']);
    for (const [tab, name] of [['主升浪', '样本甲'], ['震荡低吸', '样本甲'], ['突破回踩', '样本乙'], ['小阳反包', '样本丙'], ['共振', '样本甲']]) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await expect(names).toHaveText([name]);
    }
    await rows.first().getByRole('button', {name:'展开样本甲详情'}).click();
    await expect(page.locator('tr.dp-detail-row .dp-signal')).toHaveCount(2);
    await page.getByRole('button', { name: '综合', exact: true }).click();
    const history = page.getByLabel('历史批次');
    await history.selectOption(previous.id);
    await expect(names).toHaveText(['历史样本']);
    await checkWidth(page);
    const scan = page.getByRole('button', { name: '手动扫描' });
    await scan.click();
    await expect(page.getByText(/扫描中/)).toBeVisible();
    await expect(history).toHaveValue('');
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
  await expect(page.getByRole('button', {name:'强趋势股'})).toBeVisible();
  await expect(page.getByRole('button', { name: '手动扫描' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '立即选股' })).toBeVisible();
});

async function mockNowFlow(page: Page, role: 'admin' | 'user') {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const nows: unknown[] = [];
  let busy = false;
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { nickname: role === 'admin' ? '测试' : '访客', role } } }));
  await page.route('**/api/daily-picks**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith('/now')) {
      nows.push([req.method(), req.headers()['x-app-request'], req.postDataJSON()]);
      busy = true;
      await new Promise(resolve => setTimeout(resolve, 1000));
      return route.fulfill({ status: 202, json: { busy } });
    }
    const done = nows.length > 0 && !busy;
    return route.fulfill({ json: {
      runs: done ? [realtime, latest, previous] : [latest, previous],
      run: done ? realtime : latest,
      items: done ? [realtimeItem] : items,
      stats: [], busy,
    } });
  });
  await page.goto('/');
  await page.getByRole('link', { name: '每日选股' }).click();
  await expect(page).toHaveURL(/\/daily-picks$/);
  await expect(page.getByRole('button', { name: '手动扫描' })).toHaveCount(role === 'admin' ? 1 : 0);
  const nowBtn = page.getByRole('button', { name: '立即选股' });
  await expect(nowBtn).toBeVisible();
  await nowBtn.click();
  await expect(page.getByText(/正在按当前价格运行五项策略/)).toBeVisible();
  await expect(nowBtn).toBeDisabled();
  await expect.poll(() => nows).toEqual([['POST', 'stock-web', {}]]);
  busy = false;
  await expect(page.locator('main strong').first()).toHaveText('2025-06-06 14:30:00 · 实时', { timeout: 8000 });
  await expect(page.getByRole('option', { name: /实时/ })).toHaveCount(1);
  const names = page.locator('table.dp-table tbody tr.dp-pick-row .dp-stock strong');
  await expect(names).toHaveText(['实时样本'], { timeout: 8000 });
  const row = page.locator('table.dp-table tbody tr.dp-pick-row').first();
  await expect(row).toContainText('反包昨日');
  await page.getByRole('button', { name: '小阳反包', exact: true }).click();
  await expect(names).toHaveText(['实时样本']);
  await row.getByRole('button', { name: '展开实时样本详情' }).click();
  await expect(page.locator('tr.dp-detail-row .dp-signal strong').first()).toHaveText('反包昨日 · 88 分');
  await expect(nowBtn).toBeEnabled();
  expect(errors).toEqual([]);
}

test('管理员立即选股：请求、状态文案与实时批次', async ({ page }) => {
  await mockNowFlow(page, 'admin');
});

test('普通用户立即选股：入口可见可用，手动扫描仍隐藏', async ({ page }) => {
  await mockNowFlow(page, 'user');
});
test('五策略批次按综合分和成交额排序，切换历史恢复旧口径', async ({ page }) => {
  const run = { ...latest, version: 2, flowSource: '腾讯', mode: 'close', count: 6 };
  const picks = ['trend','kdj','kline','engulf_flow','pullback','kdj'].map((strategy,i) => ({
    ...signal, strategy, changePct: 0, score:[12,1,3,1.236,81.2,1][i], sortKey:[1,i], reason: '命中' + strategy, compositeScore: i<2 ? 40 : 20,
    code: i<2 ? signal.code : '60000'+i, name: i<2 ? '共振股' : '股票'+i, amount: Math.max(i,1)*2e8,
  }));
  await page.route('**/api/auth/me', route => route.fulfill({json:{user:{nickname:'测试',role:'user'}}}));
  await page.route('**/api/daily-picks**', route => {
    const old = route.request().url().includes('id=prior');
    return route.fulfill({ json:{runs:[run,previous],run:old ? previous : run,items:old ? [signal] : picks,stats:[],busy:false}});
  });
  await page.setViewportSize({width:375,height:844});
  await page.goto('/daily-picks');
  await expect(page.getByText(/资金来源 腾讯/)).toBeVisible();
  await expect(page.locator('.dp-table th:nth-child(-n+5)')).toHaveText(['股票','参考价','今日涨跌幅','成交额',/综合分/]);
  const neutral = page.locator('.dp-pick-row td:nth-child(3)').first();
  await expect(neutral).toHaveText('0.00%');
  await expect(neutral).not.toHaveClass(/dp-up|dp-down/);
  await page.getByText(/行情与数据源提示/).click();
  await expect(page.getByText('报价过期，已剔除一只')).toBeVisible();
  await expect(page.locator('.dp-tabs button')).toHaveText(['综合','大阳线回踩到位','反包/母子线次数','反包+主力净流入','KDJ横盘超卖金叉','强趋势股','共振']);
  await checkWidth(page);
  await expect(page.locator('.dp-stock strong')).toHaveText(['共振股','股票5','股票4','股票3','股票2']);
  await expect(page.locator('th[aria-sort=descending]')).toContainText('综合分');
  for (const text of ['回踩 81.2/100 分','宽松反包 3 次','主力净流入 1.24 亿元','趋势 12/13 分','横盘'])
    await expect(page.locator('.dp-table tbody')).toContainText(text);
  await page.getByRole('button',{name:'共振',exact:true}).click();
  await expect(page.locator('.dp-stock strong')).toHaveText(['共振股']);
  await page.getByRole('button',{name:'展开共振股详情'}).click();
  for (const text of ['低吸','追涨','命中kdj','命中trend','趋势 12/13 分','横盘']) await expect(page.locator('.dp-detail')).toContainText(text);
  await page.getByRole('button',{name:'KDJ横盘超卖金叉'}).click();
  await expect(page.locator('.dp-stock strong')).toHaveText(['股票5','共振股']);
  await page.getByLabel('历史批次').selectOption(previous.id);
  await expect(page.locator('.dp-pick-row')).toContainText('主升浪');
  await expect(page.locator('th[aria-sort=descending]')).toContainText('成交额');
});
