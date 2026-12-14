import {expect, test} from './fixtures';

const id = '00000000-0000-4000-8000-000000000036';
const start = '2026-11-09';
const buyDate = '2026-11-10';
const sellDate = '2026-11-11';
const end = '2026-11-12';
const unavailableReason = '缺少成交模拟所需的未复权行情';
const report = {
  type: 'winrate', symbol: '000001', name: '平安银行', source: '测试快照',
  period: {first: start, last: end}, methodology: ['不计交易成本'],
  metrics: {returnPct: 3.2, totalProfit: 3200, realizedProfit: 3200, unrealizedProfit: 0,
    wins: 1, losses: 0, openTrades: 0, closedTrades: 1, winRatePct: 100, tradingDays: 4},
  trades: [{buyDate, buyPrice: 10, exitDate: sellDate, exitPrice: 10.32, outcome: 'win',
    reason: '触及卖出价', profit: 3200, returnPct: 3.2, valuationPrice: 10.32}],
  marketData: {source: '测试快照', rows: [
    {date: start, open: 10.2, high: 10.3, low: 10.1, close: 10.15},
    {date: buyDate, open: 10.1, high: 10.2, low: 9.95, close: 10.15},
    {date: sellDate, open: 10.2, high: 10.4, low: 10.1, close: 10.35},
    {date: end, open: 10.35, high: 10.5, low: 10.3, close: 10.45},
  ]},
};
const execution = {
  initialCapital: 100000, netProfit: 2850, returnPct: 2.85, fees: 120, slippageCost: 198,
  realizedProfit: 2850, unrealizedProfit: 0, winRatePct: 100, closedTrades: 1, openTrades: 0,
  trades: [{buyDate, buyPrice: 10.01, sellDate, sellPrice: 10.31, shares: 9900, fees: 120, profit: 2850}],
  skips: [{date: start, reason: '未触及买入价'}], methodology: ['成交价已含滑点，净收益已扣交易费用。'],
  outOfSample: {start: sellDate, end, netProfit: 0, returnPct: 0, closedTrades: 0},
};

for (const viewport of [{width: 390, height: 844}, {width: 1440, height: 1000}]) {
  for (const [scenario, extra] of [
    ['净成交模拟', {execution}],
    ['无样本外区间', {execution: {...execution, outOfSample: null}}],
    ['旧版记录', {}],
    ['模拟不可用', {execution: {unavailableReason}}],
  ] as const) {
    test(`普通回测 ${viewport.width}px · ${scenario}`, async ({page}) => {
      await page.setViewportSize(viewport);
      const job = {
        id, kind: 'backtest', status: 'completed', createdAt: '2026-11-13T08:00:00Z',
        input: {strategyType: 'winrate', symbol: report.symbol, start, end, entryMode: 'fixed',
          buyPrice: 10, sellPrice: 10.32, stopLoss: 9},
        result: {...report, ...extra},
      };
      await page.route('**/api/research/jobs?kind=backtest', route => route.fulfill({json: {jobs: [job]}}));
      await page.route(`**/api/research/jobs/${id}`, route => route.fulfill({json: job}));
      await page.route(`**/api/research/jobs/${id}/events`, route => route.fulfill({status: 204}));
      await page.goto('/backtest');
      const details = page.locator('.backtest-record').getByRole('button', {name: '查看详情', exact: true});
      await expect(details).toBeVisible();
      const pageFits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      await expect.poll(pageFits).toBe(true);
      await details.click();
      const dialog = page.getByRole('dialog', {name: '胜率与收益明细'});
      await expect(dialog.getByRole('heading', {name: /胜率结果/})).toBeVisible();
      await expect(dialog.getByText(/3\.20?%/).first()).toBeVisible();

      if (scenario === '旧版记录' || scenario === '模拟不可用') {
        if (scenario === '模拟不可用') await expect(dialog.getByText(unavailableReason, {exact: false})).toBeVisible();
        await expect(dialog.getByText(/净收益率|2\.85%/)).toHaveCount(0);
      } else {
        await expect(dialog.getByText('净成交模拟').first()).toBeVisible();
        const net = dialog.getByText('净收益率').first();
        await expect(net).toBeVisible();
        await expect(net.locator('..')).toContainText(/2\.85\s*%/);
        const fees = dialog.getByText('交易费用').first();
        await expect(fees).toBeVisible();
        await expect(fees.locator('..')).toContainText(/\b120(?:\.00)?\b/);
        if (scenario === '净成交模拟') {
          await expect(dialog.getByText('样本外').first()).toBeVisible();
          await net.scrollIntoViewIfNeeded();
          await page.screenshot({path: `artifacts/p0-${viewport.width}.png`, animations: 'disabled'});
        }
      }
      await expect(dialog).not.toContainText(/NaN|undefined|Infinity/);
      await expect.poll(pageFits).toBe(true);
      await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  }
}
