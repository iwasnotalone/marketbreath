import {test, expect, type Page, type BrowserContext} from '@playwright/test';

const desktop = {width: 1440, height: 900};
const mobile = {width: 390, height: 844};
const userA = {id: '01000000-0000-4000-8000-000000000101', phone: '13800000001', nickname: '普通用户', role: 'user', createdAt: '2026-01-01T00:00:00Z'};
const userB = {id: '01000000-0000-4000-8000-000000000102', phone: '13800000002', nickname: '另一用户', role: 'user', createdAt: '2026-01-02T00:00:00Z'};
const admin = {id: '01000000-0000-4000-8000-000000000103', phone: '13800000003', nickname: '管理员', role: 'admin', createdAt: '2026-01-03T00:00:00Z'};

const nativeFits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const expectNoHorizontalOverflow = async (page: Page) => expect.poll(() => nativeFits(page)).toBe(true);

async function mockAuth(page: Page, user: Record<string, unknown>) {
  await page.route(/\/api\/auth\/me$/, route => route.fulfill({json: {user}}));
}

function weekdays(start: string, count: number) {
  const dates: string[] = [];
  const cursor = new Date(start + 'T00:00:00Z');
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

// Dashboard fixture: the latest month has fewer than five sessions while older months are plentiful.
// If the regime card receives unfiltered records it would wrongly show a 5-day baseline and classify the latest day as 修复.
const oldSessions = weekdays('2025-12-15', 20);
const regimeDates = [...oldSessions, '2026-02-20', '2026-03-02', '2026-03-10'];
const breadthRecords = regimeDates.map(date => {
  const latest = date === '2026-03-10';
  return {
    date, sourceTime: date + '15:00:00',
    up: latest ? 5280 : 2880,
    down: latest ? 4320 : 6720,
    total: 9600, covered: 9600, excluded: 400,
    collectedAt: '2026-03-10T08:00:00Z',
  };
});
const indexCandles = [
  ...regimeDates.map((date, i) => {
    const close = 1000 + i * 5;
    return {date, open: close - 2, close, low: close - 4, high: close + 3};
  }),
  // A future index bar beyond the latest breadth date must never leak into the regime card.
  {date: '2026-03-11', open: 1300, close: 1310, low: 1290, high: 1320},
];
const breadthPayload = {
  records: breadthRecords,
  metadata: {
    provider: 'akshare', universeSize: 10000,
    start: breadthRecords[0].date, end: breadthRecords.at(-1)!.date,
    source: 'AKShare', sourceUrl: 'https://example.test/akshare',
    scope: '沪深 A 股测试股票池', methodology: '测试口径', historyNote: '测试历史说明',
    verification: {latestMatched: true, snapshotCompared: false},
    collectedAt: '2026-03-10T08:30:00Z',
  },
};

test.describe('P1 仪表盘市场环境', () => {
  test('最近历史市场环境随区间重算，不读取区间外或未来数据', async ({page}) => {
    await page.setViewportSize(desktop);
    await mockAuth(page, userA);
    await page.route(/\/api\/breadth\/year$/, route => route.fulfill({json: breadthPayload}));
    await page.route(/\/api\/breadth\/intraday$/, route => route.fulfill({json: {
      date: '2026-03-10', asOf: '2026-03-10T07:00:00Z', validUntil: '2026-03-10T07:05:00Z', status: 'closed', records: [],
    }}));
    await page.route(/\/api\/index\/csi-all-share$/, route => route.fulfill({json: {records: indexCandles, metadata: {source: 'AKShare'}}}));

    await page.goto('/');
    const regime = page.locator('section[aria-label="市场环境"]');
    await expect(regime).toBeVisible();
    await expect(page.getByRole('button', {name: '最近一个月', exact: true})).toHaveAttribute('aria-pressed', 'true');

    // Default 最近一个月 keeps only 2026-02-20, 2026-03-02 and 2026-03-10.
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await expect(regime.locator('.p1-row').first().locator('time')).toHaveText('2026-03-10');
    await expect(regime.locator('.p1-tag')).toHaveText('分化');
    const trend = regime.locator('.p1-metrics > div').filter({hasText: '近 5 日趋势'});
    await expect(trend.locator('strong')).toHaveText('—');
    await expect(regime.getByText('近 5 日有效广度不足，不判断修复。')).toBeVisible();
    await expect(regime).toContainText('上涨 / 下跌');
    await expect(regime.locator('.p1-metrics > div').filter({hasText: '上涨 / 下跌'}).locator('strong')).toHaveText('55.00% / 45.00%');
    await expect(regime.locator('.p1-metrics > div').filter({hasText: '中证全指'}).locator('strong')).toHaveText('0.45%');
    await expect(regime).toContainText('较 2026-03-02 收盘');
    const recent = regime.locator('details').filter({hasText: '近期状态'});
    await expect(recent.locator('summary')).toHaveText('近期状态 · 最近 3 个交易日');
    await recent.locator('summary').click();
    await expect(recent.locator('.p1-item')).toHaveCount(3);
    expect(await recent.locator('.p1-item time').allTextContents()).toEqual(['2026-03-10', '2026-03-02', '2026-02-20']);
    await expect(regime).not.toContainText('2025-12-15');
    await expect(regime).not.toContainText('2026-03-11');

    // Expanding to 近三个月 includes older sessions, so the 4-day baseline and 修复 state become available.
    await page.getByRole('button', {name: '近三个月', exact: true}).click();
    await expect(page.locator('tbody tr')).toHaveCount(23);
    await expect(regime.locator('.p1-tag')).toHaveText('修复');
    await expect(trend.locator('strong')).toHaveText('30.00% → 55.00%');
    await expect(regime.getByText('近 5 日有效广度不足，不判断修复。')).toHaveCount(0);
    await expect(recent.locator('summary')).toHaveText('近期状态 · 最近 5 个交易日');
    await expect(recent.locator('.p1-item')).toHaveCount(5);

    // Shrinking back to 近 7 日 must keep only the last seven sessions and never show older/future dates.
    await page.getByRole('button', {name: '近 7 日', exact: true}).click();
    await expect(page.locator('tbody tr')).toHaveCount(7);
    const lastSeven = await page.locator('tbody tr td:first-child').allTextContents();
    expect(lastSeven).toHaveLength(7);
    expect(lastSeven).not.toContain('2025-12-15');
    await expect(recent.locator('.p1-item')).toHaveCount(5);
    const shownDates = await recent.locator('.p1-item time').allTextContents();
    for (const date of shownDates) expect(lastSeven).toContain(date);
    await expect(regime.locator('.p1-row').first().locator('time')).toHaveText('2026-03-10');
    await expect(regime).not.toContainText('2026-03-11');

    await page.getByRole('button', {name: '最近一个月', exact: true}).click();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await expect(page.locator('canvas')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize(mobile);
    await expectNoHorizontalOverflow(page);
    await expect(regime.getByText('近 5 日有效广度不足，不判断修复。')).toBeVisible();
    await page.screenshot({path: 'artifacts/p1-regime-390.png', fullPage: true});
  });
});

const metricsPayload = (days: number) => {
  if (days === 7) return {
    days, generatedAt: '2026-12-15T02:03:04Z',
    tasks: {total: 20, completed: 15, failed: 2, needsReview: 1, cancelled: 1, pending: 1, successRate: 75, p50Ms: 500, p95Ms: 1200},
    models: {calls: 10, failed: 1, tokens: null, meteredCalls: 8},
    tools: {calls: 12, failed: 1, cached: 3},
    daily: [{date: '2026-12-14', total: 8, completed: 6, failed: 1}, {date: '2026-12-15', total: 12, completed: 9, failed: 1}],
    recent: [
      {traceId: 'trace-abc', kind: 'analysis', status: 'completed', durationMs: 1500, createdAt: '2026-12-15T01:02:03Z'},
      {traceId: null, kind: 'backtest', status: 'failed', durationMs: null, createdAt: '2026-12-14T06:00:00Z'},
    ],
  };
  if (days === 1) return {
    days, generatedAt: '2026-12-15T02:04:05Z',
    tasks: {total: 4, completed: 0, failed: 4, needsReview: 0, cancelled: 0, pending: 0, successRate: 0, p50Ms: 0, p95Ms: 0},
    models: {calls: 2, failed: 0, tokens: 0, meteredCalls: 2},
    tools: {calls: 0, failed: 0, cached: 0},
    daily: [{date: '2026-12-15', total: 4, completed: 0, failed: 4}],
    recent: [{traceId: null, kind: 'analysis', status: 'failed', durationMs: null, createdAt: '2026-12-15T02:00:00Z'}],
  };
  return {
    days, generatedAt: '2026-12-15T02:05:06Z',
    tasks: {total: 0, completed: 0, failed: 0, needsReview: 0, cancelled: 0, pending: 0, successRate: null, p50Ms: null, p95Ms: null},
    models: {calls: 0, failed: 0, tokens: null, meteredCalls: 0},
    tools: {calls: 0, failed: 0, cached: 0},
    daily: [], recent: [],
  };
};

test.describe('P1 管理员 Agent 监控', () => {
  test('非管理员不能进入管理后台，也不请求管理员接口', async ({page}) => {
    await page.setViewportSize(desktop);
    await mockAuth(page, userA);
    const adminRequests: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/api/admin/')) adminRequests.push(request.url());
    });
    await page.goto('/admin');
    await expect(page.getByRole('heading', {name: '仅管理员可访问'})).toBeVisible();
    await expect(page.getByRole('heading', {name: '管理后台', exact: true})).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Agent 监控'})).toHaveCount(0);
    expect(adminRequests).toEqual([]);
  });

  test('空、完整、零值指标正确区分，成功率与 p95 的 null 不等于 0', async ({page}) => {
    await page.setViewportSize(desktop);
    await mockAuth(page, admin);
    await page.route(/\/api\/research\/capabilities$/, route => route.fulfill({json: {
      researchMemory: true, knowledge: true, knowledgeIndexing: true, stack: 'postgres',
      models: [{id: 'deepseek', label: 'DeepSeek', model: 'deepseek-v4-pro', configured: true}],
    }}));
    await page.route(/\/api\/admin\/overview$/, route => route.fulfill({json: {users: 1, conversations: 2, jobs: 7, failedJobs: 2, events: 4, legacyJobs: 0}}));
    await page.route(/\/api\/admin\/users(\?|$)/, route => route.fulfill({json: {users: [], total: 0}}));
    await page.route(/\/api\/admin\/agent-metrics(\?|$)/, route => {
      const days = Number(new URL(route.request().url()).searchParams.get('days') || '7');
      return route.fulfill({json: metricsPayload(days)});
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', {name: '管理后台', exact: true})).toBeVisible();
    const metricsTab = page.getByRole('button', {name: 'Agent 监控', exact: true});
    await expect(metricsTab).toBeVisible();
    await metricsTab.click();

    const metrics = page.locator('section.agent-metrics');
    const summaryCard = (label: string) => metrics.locator('.agent-summary article').filter({hasText: label});
    await expect(metrics.getByRole('button', {name: '近 7 天', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await expect(metrics).toContainText('更新于');

    // Full report: null token count reads 未知 and null durations read —.
    await expect(summaryCard('任务成功率').locator('strong')).toHaveText('75%');
    await expect(summaryCard('任务成功率')).toContainText('共 20 · 完成 15 · 失败 2');
    await expect(summaryCard('P95 耗时').locator('strong')).toHaveText('1,200 ms');
    await expect(summaryCard('P95 耗时')).toContainText('P50 500 ms');
    await expect(summaryCard('已计量 Token').locator('strong')).toHaveText('未知');
    await expect(summaryCard('已计量 Token')).toContainText('已计量 8/10 次 · 模型失败 1');
    await expect(summaryCard('工具调用').locator('strong')).toHaveText('12');
    await expect(summaryCard('工具调用')).toContainText('缓存命中 3 · 失败 1');
    await expect(metrics).toContainText('待处理 1 · 待复核 1 · 已取消 1');
    await expect(metrics.locator('.agent-trend > div')).toHaveCount(3);
    const recentRows = metrics.locator('tbody tr');
    await expect(recentRows).toHaveCount(2);
    await expect(recentRows.nth(0)).toContainText('trace-abc');
    await expect(recentRows.nth(0)).toContainText('1,500 ms');
    await expect(recentRows.nth(1).locator('td').nth(0)).toHaveText('—');
    await expect(recentRows.nth(1).locator('td').nth(3)).toHaveText('—');
    await expect(metrics).not.toContainText(/NaN|undefined|Infinity/);
    await expectNoHorizontalOverflow(page);

    // Zero report: 0% success, 0 ms latency and 0 tokens must not collapse into null/—/未知.
    await metrics.getByRole('button', {name: '今天', exact: true}).click();
    await expect(metrics.getByRole('button', {name: '今天', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await expect(summaryCard('任务成功率').locator('strong')).toHaveText('0%');
    await expect(summaryCard('P95 耗时').locator('strong')).toHaveText('0 ms');
    await expect(summaryCard('P95 耗时')).toContainText('P50 0 ms');
    await expect(summaryCard('已计量 Token').locator('strong')).toHaveText('0');
    await expect(summaryCard('已计量 Token')).toContainText('已计量 2/2 次');
    await expect(recentRows).toHaveCount(1);
    await expect(recentRows.first().locator('td').nth(0)).toHaveText('—');
    await expect(recentRows.first().locator('td').nth(3)).toHaveText('—');

    // Empty report: all-null metrics show — / 未知 and empty-state messages.
    await metrics.getByRole('button', {name: '近 30 天', exact: true}).click();
    await expect(summaryCard('任务成功率').locator('strong')).toHaveText('—');
    await expect(summaryCard('P95 耗时').locator('strong')).toHaveText('—');
    await expect(summaryCard('已计量 Token').locator('strong')).toHaveText('未知');
    await expect(metrics.getByText('所选时段暂无任务')).toBeVisible();
    await expect(metrics.getByText('暂无追踪记录')).toBeVisible();
    await expect(metrics).not.toContainText(/NaN|undefined|Infinity/);

    // Mobile layout with the full report visible and screenshot artifact.
    await page.setViewportSize(mobile);
    await metrics.getByRole('button', {name: '近 7 天', exact: true}).click();
    await expect(summaryCard('任务成功率').locator('strong')).toHaveText('75%');
    await expectNoHorizontalOverflow(page);
    await page.screenshot({path: 'artifacts/p1-metrics-390.png', fullPage: true});
  });
});

const legacyId = '02000000-0000-4000-8000-000000000001';
const start = '2026-11-09';
const buyDate = '2026-11-10';
const sellDate = '2026-11-11';
const end = '2026-11-12';
const marketData = {
  source: '测试快照', dataVersion: 'test-v1', requestedStart: start, requestedEnd: end,
  rows: [
    {date: start, open: 10.2, high: 10.3, low: 10.1, close: 10.15},
    {date: buyDate, open: 10.1, high: 10.2, low: 9.95, close: 10.15},
    {date: sellDate, open: 10.2, high: 10.4, low: 10.1, close: 10.35},
    {date: end, open: 10.35, high: 10.5, low: 10.3, close: 10.45},
  ],
};
const baseReport = {
  type: 'winrate', symbol: '000001', name: '平安银行', source: '测试快照',
  period: {first: start, last: end}, methodology: ['不计交易成本'],
  metrics: {returnPct: 3.2, totalProfit: 3200, realizedProfit: 3200, unrealizedProfit: 0,
    wins: 1, losses: 0, openTrades: 0, closedTrades: 1, winRatePct: 100, tradingDays: 4},
  trades: [{buyDate, buyPrice: 10, exitDate: sellDate, exitPrice: 10.32, outcome: 'win',
    reason: '触及卖出价', profit: 3200, returnPct: 3.2, valuationPrice: 10.32}],
  marketData,
};
const execution = {
  initialCapital: 100000, netProfit: 2850, returnPct: 2.85, fees: 120, slippageCost: 198,
  realizedProfit: 2850, unrealizedProfit: 0, winRatePct: 100, closedTrades: 1, openTrades: 0,
  trades: [{buyDate, buyPrice: 10.01, sellDate, sellPrice: 10.31, shares: 9900, fees: 120, profit: 2850}],
  skips: [{date: start, reason: '未触及买入价'}],
  methodology: ['成交价已含滑点，净收益已扣交易费用。'],
  outOfSample: {start: sellDate, end, netProfit: 0, returnPct: 0, closedTrades: 0},
};

function backtestJob(id: string, result: Record<string, unknown>) {
  return {
    id, kind: 'backtest', status: 'completed', createdAt: '2026-11-13T08:00:00Z',
    input: {strategyType: 'winrate', symbol: '000001', start, end, entryMode: 'fixed',
      buyPrice: 10, sellPrice: 10.32, stopLoss: 9},
    result,
  };
}

async function openBacktestReport(page: Page, job: ReturnType<typeof backtestJob>, viewport: {width: number; height: number}) {
  await page.setViewportSize(viewport);
  await mockAuth(page, userA);
  await page.route(/\/api\/research\/jobs\?kind=backtest$/, route => route.fulfill({json: {jobs: [job]}}));
  await page.route(new RegExp(`/api/research/jobs/${job.id}$`), route => route.fulfill({json: job}));
  await page.route(new RegExp(`/api/research/jobs/${job.id}/events$`), route => route.fulfill({status: 204}));
  await page.route(new RegExp(`/api/research/jobs/${job.id}/market-data$`), route => route.fulfill({json: marketData}));
  await page.goto('/backtest');
  const details = page.locator('.backtest-record').first().getByRole('button', {name: '查看详情', exact: true});
  await expect(details).toBeVisible();
  await details.click();
  const dialog = page.getByRole('dialog', {name: '胜率与收益明细'});
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', {name: /理论触达胜率结果/})).toBeVisible();
  return dialog;
}

test.describe('P1 普通回测参数优化', () => {
  test('旧版回测记录兼容，不渲染参数优化且双端无横向溢出', async ({page}) => {
    const dialog = await openBacktestReport(page, backtestJob(legacyId, {...baseReport}), desktop);
    await expect(dialog.getByText('历史报告仅保存了理论触达结果。请重新回测以获取净成交模拟。')).toBeVisible();
    await expect(dialog.getByText(/3\.20?%/).first()).toBeVisible();
    await expect(dialog.getByRole('heading', {name: '参数优化'})).toHaveCount(0);
    await expect(dialog.locator('section[aria-label="参数优化"]')).toHaveCount(0);
    await expect(dialog).not.toContainText(/NaN|undefined|Infinity/);
    await expectNoHorizontalOverflow(page);
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    await page.setViewportSize(mobile);
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expectNoHorizontalOverflow(page);
    await expect(dialog.getByText('历史报告仅保存了理论触达结果。请重新回测以获取净成交模拟。')).toBeVisible();
  });

  test('新优化展示训练排名、样本外验证与口径，移动端截图', async ({page}) => {
    const optimization = {
      trainStart: '2026-05-01', trainEnd: '2026-09-30', testStart: '2026-10-01', testEnd: '2026-11-12',
      candidates: [
        {label: 'MA20 · 固定止损 5%', params: {maPeriod: 20, stopLossPct: 5, entryMode: 'ma'}, trainReturnPct: 12.5, trainTrades: 18, trainWinRatePct: 61.1},
        {label: 'MA10 · 固定止损 5%', params: {maPeriod: 10, stopLossPct: 5, entryMode: 'ma'}, trainReturnPct: 8.2, trainTrades: 22, trainWinRatePct: 54.5},
      ],
      validation: {returnPct: 4.6, closedTrades: 12, winRatePct: 58.3},
      methodology: ['训练段与验证段按时间先后切分。', '排名仅使用训练净收益率，不自动应用。'],
    };
    const dialog = await openBacktestReport(page, backtestJob(legacyId, {...baseReport, execution, optimization}), desktop);
    const card = dialog.locator('section[aria-label="参数优化"]');
    await expect(card).toBeVisible();
    await expect(card.getByRole('heading', {name: '参数优化'})).toBeVisible();
    await expect(card).toContainText('前 70% 按训练净收益率排名，仅第一名进入后 30% 样本外验证。结果不自动应用。');
    await expect(card).toContainText('训练第一名 · MA20 · 固定止损 5%');
    await expect(card).toContainText('验证期 2026-10-01 至 2026-11-12');
    await expect(card.locator('.p1-metrics > div').filter({hasText: '验证净收益率'}).locator('strong')).toHaveText('4.6%');
    await expect(card.locator('.p1-metrics > div').filter({hasText: '验证平仓笔数'}).locator('strong')).toHaveText('12');
    await expect(card.locator('.p1-metrics > div').filter({hasText: '验证胜率'}).locator('strong')).toHaveText('58.3%');
    await expect(card).not.toContainText('样本不足');
    await expect(card).toContainText('多次筛选可能过拟合，训练排名不代表未来表现。');

    const ranking = card.locator('details').filter({hasText: '训练排名'});
    await expect(ranking.locator('summary')).toHaveText('训练排名 · 2 组（2026-05-01 至 2026-09-30）');
    await ranking.locator('summary').click();
    const ranks = ranking.locator('.p1-rank');
    await expect(ranks).toHaveCount(2);
    await expect(ranks.nth(0)).toContainText('#1 MA20 · 固定止损 5%');
    await expect(ranks.nth(0)).toContainText('maPeriod=20 · stopLossPct=5 · entryMode=ma');
    await expect(ranks.nth(0)).toContainText('12.5%');
    await expect(ranks.nth(1)).toContainText('#2 MA10 · 固定止损 5%');
    await expect(ranks.nth(1)).toContainText('8.2%');
    const methodology = card.locator('details').filter({hasText: '优化口径'});
    await methodology.locator('summary').click();
    await expect(methodology.locator('li')).toHaveCount(2);
    await expect(methodology).toContainText('排名仅使用训练净收益率，不自动应用。');
    await expect(dialog).not.toContainText(/NaN|undefined|Infinity/);
    await expectNoHorizontalOverflow(page);
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    await page.setViewportSize(mobile);
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expectNoHorizontalOverflow(page);
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeVisible();
    await page.screenshot({path: 'artifacts/p1-optimize-390.png'});
  });

  test('参数优化不可用、缺少验证与样本不足提示', async ({page}) => {
    const unavailableJob = backtestJob('02000000-0000-4000-8000-000000000002', {
      ...baseReport, execution, optimization: {unavailableReason: '缺少成交模拟所需的未复权行情'},
    });
    let dialog = await openBacktestReport(page, unavailableJob, desktop);
    await expect(dialog.getByRole('heading', {name: '参数优化'})).toBeVisible();
    await expect(dialog.getByText('参数优化不可用：缺少成交模拟所需的未复权行情')).toBeVisible();
    await expect(dialog).not.toContainText('训练第一名');
    await expect(dialog.locator('section[aria-label="参数优化"]')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    // Same page, second scenario: sparse training trades and no out-of-sample validation.
    await page.unroute(/\/api\/research\/jobs\?kind=backtest$/);
    const sparseJob = backtestJob('02000000-0000-4000-8000-000000000003', {
      ...baseReport, execution, optimization: {
        trainStart: '2026-05-01', trainEnd: '2026-09-30', testStart: '2026-10-01', testEnd: '2026-11-12',
        candidates: [{label: 'MA5 · 止损 3%', params: {maPeriod: 5, stopLossPct: 3, entryMode: 'ma'}, trainReturnPct: 2.1, trainTrades: 6, trainWinRatePct: 50}],
        validation: null,
        methodology: ['样本外区间没有足够交易时不做结论。'],
      },
    });
    await page.route(/\/api\/research\/jobs\?kind=backtest$/, route => route.fulfill({json: {jobs: [sparseJob]}}));
    await page.route(new RegExp(`/api/research/jobs/${sparseJob.id}$`), route => route.fulfill({json: sparseJob}));
    await page.route(new RegExp(`/api/research/jobs/${sparseJob.id}/events$`), route => route.fulfill({status: 204}));
    await page.route(new RegExp(`/api/research/jobs/${sparseJob.id}/market-data$`), route => route.fulfill({json: marketData}));
    await page.goto('/backtest');
    const details = page.locator('.backtest-record').first().getByRole('button', {name: '查看详情', exact: true});
    await expect(details).toBeVisible();
    await details.click();
    dialog = page.getByRole('dialog', {name: '胜率与收益明细'});
    await expect(dialog).toBeVisible();
    const card = dialog.locator('section[aria-label="参数优化"]');
    await expect(card).toContainText('训练第一名 · MA5 · 止损 3%');
    await expect(card.getByText('暂无样本外验证结果。')).toBeVisible();
    await expect(card).toContainText('第一名训练或验证期平仓不足 10 笔，或缺少交易统计，样本不足。');
    await expect(dialog).not.toContainText(/NaN|undefined|Infinity/);

    await page.setViewportSize(mobile);
    await expectNoHorizontalOverflow(page);
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

type Memory = {text: string; updatedAt: string | null};
type MemoryRequest = {method: string; body: string | null; headers: Record<string, string>};

async function mockAnalysisApp(
  context: BrowserContext,
  user: Record<string, unknown>,
  shared?: {memories: Map<string, Memory>; key: string},
) {
  await context.route(/\/api\/auth\/me$/, route => route.fulfill({json: {user}}));
  await context.route(/\/api\/research\/capabilities$/, route => route.fulfill({json: {researchMemory: true, knowledge: false, stack: 'sqlite'}}));
  await context.route(/\/api\/research\/conversations$/, route => route.fulfill({json: {conversations: []}}));
  await context.route(/\/api\/research\/conversations\/[^/]+$/, route => route.fulfill({json: {conversation: null, jobs: []}}));
  let local: Memory = {text: '', updatedAt: null};
  const read = () => shared ? shared.memories.get(shared.key)! : local;
  const write = (value: Memory) => {
    if (shared) shared.memories.set(shared.key, value);
    else local = value;
  };
  const requests: MemoryRequest[] = [];
  await context.route(/\/api\/research\/memory$/, route => {
    const request = route.request();
    requests.push({method: request.method(), body: request.postData(), headers: request.headers()});
    if (request.method() === 'GET') return route.fulfill({json: read()});
    if (request.method() === 'PUT') {
      const payload = request.postDataJSON() as {text?: string};
      const next: Memory = {text: (payload.text ?? '').trim(), updatedAt: '2026-12-15T02:00:00.000Z'};
      write(next);
      return route.fulfill({json: next});
    }
    if (request.method() === 'DELETE') {
      const empty: Memory = {text: '', updatedAt: null};
      write(empty);
      return route.fulfill({json: empty});
    }
    return route.continue();
  });
  return {requests};
}

test.describe('P1 研究记忆', () => {
  test('加载、500 字校验、保存、清除确认与双端布局', async ({page}) => {
    await page.setViewportSize(desktop);
    const {requests} = await mockAnalysisApp(page.context(), userA);
    await page.goto('/analysis');
    const trigger = page.getByRole('button', {name: '研究记忆', exact: true});
    await expect(trigger).toBeVisible();
    await trigger.click();

    const dialog = page.getByRole('dialog', {name: '研究记忆'});
    await expect(dialog).toBeVisible();
    const textarea = dialog.getByRole('textbox', {name: '研究记忆'});
    await expect(textarea).toHaveValue('');
    await expect(dialog).toContainText('0/500');
    await expect(dialog.getByText('暂无记忆', {exact: true})).toBeVisible();
    const save = dialog.getByRole('button', {name: '保存记忆', exact: true});
    const clear = dialog.getByRole('button', {name: '清除记忆', exact: true});
    await expect(save).toBeDisabled();
    await expect(clear).toBeDisabled();

    const tooLong = '字'.repeat(501);
    await textarea.fill(tooLong);
    await expect(dialog).toContainText('501/500');
    await expect(dialog.getByRole('alert')).toContainText('研究记忆不能超过 500 字');
    await expect(save).toBeDisabled();

    const boundary = '字'.repeat(500);
    await textarea.fill(boundary);
    await expect(dialog).toContainText('500/500');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(save).toBeEnabled();

    const text = '偏好：关注 20 日趋势，单笔风险不超过 1%。';
    await textarea.fill(text);
    await expect(dialog).toContainText(`${Array.from(text).length}/500`);
    await save.click();
    await expect(dialog.getByRole('status')).toHaveText('记忆已保存');
    const put = requests.find(r => r.method === 'PUT');
    expect(put).toBeTruthy();
    expect(JSON.parse(put!.body!)).toEqual({text});
    expect(put!.headers['x-app-request']).toBe('stock-web');
    await expect(textarea).toHaveValue(text);
    await expect(dialog.getByText(/更新于/)).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(clear).toBeEnabled();

    // Cancel confirmation: no DELETE, draft and saved state stay intact.
    let dismissedMessage = '';
    page.once('dialog', async nativeDialog => {
      dismissedMessage = nativeDialog.message();
      await nativeDialog.dismiss();
    });
    await clear.click();
    await expect.poll(() => dismissedMessage).toContain('确定清除研究记忆？此操作无法撤销。');
    await page.waitForTimeout(100);
    expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(0);
    await expect(textarea).toHaveValue(text);
    await expect(dialog.getByRole('status')).toHaveText('记忆已保存');

    // Accept confirmation: DELETE clears the stored memory and the editor reflects it.
    page.once('dialog', async nativeDialog => {
      expect(nativeDialog.message()).toContain('确定清除研究记忆？此操作无法撤销。');
      await nativeDialog.accept();
    });
    await clear.click();
    await expect(dialog.getByRole('status')).toHaveText('记忆已清除');
    expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(1);
    await expect(textarea).toHaveValue('');
    await expect(dialog).toContainText('0/500');
    await expect(dialog.getByText('暂无记忆', {exact: true})).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(clear).toBeDisabled();
    expect(requests.every(r => r.headers['cache-control'] !== 'no-store' || r.headers['x-app-request'])).toBe(true);

    await expectNoHorizontalOverflow(page);
    await dialog.getByRole('button', {name: '关闭', exact: true}).click();
    await expect(dialog).toHaveCount(0);

    // Reopen at mobile width: fresh GET, no overflow, dialog fits viewport.
    await page.setViewportSize(mobile);
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(textarea).toHaveValue('');
    await expectNoHorizontalOverflow(page);
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(requests.filter(r => r.method === 'GET').length).toBeGreaterThanOrEqual(2);
  });

  test('不同登录用户的研究记忆相互隔离', async ({browser}) => {
    const memories = new Map<string, Memory>([
      ['A', {text: '', updatedAt: null}], ['B', {text: '', updatedAt: null}],
    ]);
    const contextA = await browser.newContext({viewport: desktop});
    const contextB = await browser.newContext({viewport: mobile});
    try {
      await contextA.addCookies([{name: 'uid', value: 'A', url: 'http://127.0.0.1:3001'}]);
      await contextB.addCookies([{name: 'uid', value: 'B', url: 'http://127.0.0.1:3001'}]);
      await mockAnalysisApp(contextA, userA, {memories, key: 'A'});
      await mockAnalysisApp(contextB, userB, {memories, key: 'B'});

      const pageA = await contextA.newPage();
      await pageA.goto('/analysis');
      await pageA.getByRole('button', {name: '研究记忆', exact: true}).click();
      const dialogA = pageA.getByRole('dialog', {name: '研究记忆'});
      const textA = dialogA.getByRole('textbox', {name: '研究记忆'});
      await expect(textA).toHaveValue('');
      await textA.fill('A 的偏好：关注趋势');
      await dialogA.getByRole('button', {name: '保存记忆', exact: true}).click();
      await expect(dialogA.getByRole('status')).toHaveText('记忆已保存');
      expect(memories.get('A')?.text).toBe('A 的偏好：关注趋势');
      expect(memories.get('B')?.text).toBe('');

      const pageB = await contextB.newPage();
      await pageB.goto('/analysis');
      await pageB.getByRole('button', {name: '研究记忆', exact: true}).click();
      const dialogB = pageB.getByRole('dialog', {name: '研究记忆'});
      const textB = dialogB.getByRole('textbox', {name: '研究记忆'});
      await expect(textB).toHaveValue('');
      await expect(dialogB).not.toContainText('A 的偏好');
      await expect(dialogB).toContainText('0/500');
      await expectNoHorizontalOverflow(pageB);
      await textB.fill('B 的偏好：关注波动');
      await dialogB.getByRole('button', {name: '保存记忆', exact: true}).click();
      await expect(dialogB.getByRole('status')).toHaveText('记忆已保存');
      expect(memories.get('B')?.text).toBe('B 的偏好：关注波动');
      expect(memories.get('A')?.text).toBe('A 的偏好：关注趋势');

      // Reload user A: their own memory returns and user B's text never appears.
      await pageA.reload();
      await expect(pageA.getByRole('button', {name: '研究记忆', exact: true})).toBeVisible();
      await pageA.getByRole('button', {name: '研究记忆', exact: true}).click();
      const reloadedA = pageA.getByRole('dialog', {name: '研究记忆'});
      await expect(reloadedA.getByRole('textbox', {name: '研究记忆'})).toHaveValue('A 的偏好：关注趋势');
      await expect(reloadedA).not.toContainText('B 的偏好');
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
