import { test, expect, type Page } from '@playwright/test';

const traceId = '35dbde5c-c797-444b-b81a-c75f3b7bc555';
const metrics = '/api/admin/agent-effectiveness';
const recall = '/api/research/recall';
const now = '2026-12-18T08:00:00Z';
const mobile = { width: 390, height: 844 };

async function capture(page: Page, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/effectiveness-${name}.png`, fullPage: true, animations: 'disabled' });
}

// Avoid the auto-registering fixtures: no session, model, or platform services required.
async function mockPlatform(page: Page, role: 'admin' | 'user', features = true) {
  const user = { id: 'user-56', nickname: '研究员', phone: null, role, createdAt: now };
  const adminRequests: string[] = [];
  const jobs = [
    { id: 'plain', status: 'completed', input: { question: '简述趋势' },
      result: { type: 'message', aiMode: 'deepseek', narrative: '无工具回答' } },
    { id: 'lookup', status: 'completed', input: { question: '查询收盘价' },
      result: { type: 'message', aiMode: 'deepseek', narrative: '带工具回答',
        toolCalls: [{ callId: 'call-1', name: 'daily_price', status: 'completed' }] } },
  ];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path.startsWith('/api/admin/')) adminRequests.push(path);
    if (path === '/api/auth/me') return send({ user });
    if (path === '/api/admin/runtime') return send({ tasks: [], indexes: [], outbox: { pending: 0, oldest: null }, counts: [], modelCalls: [] });
    if (path === metrics) {
      const days = url.searchParams.get('days');
      return send({
        tasks: 8, successRate: 87.5, p50Ms: 800, p95Ms: 2300, costMicros: 1250000,
        settled: 7, tokens: 2400, rated: 4, usefulRate: 75, toolRated: 2, toolApprovalRate: 50,
        models: [{ name: `model-${days}d`, calls: 8, failed: 1, tokens: 2400, costMicros: 1250000 }],
        users: [{ name: '用户#78ab', tasks: 8, tokens: 2400, costMicros: 1250000 }],
        tools: [{ name: 'daily_price', calls: 5, failed: 1, cached: 2 }],
        recent: [{ traceId, status: 'completed', durationMs: 960, tokens: 300, costMicros: 150000,
          steps: [{ kind: 'tool', name: 'trace_step_56', status: 'completed' }] }],
      });
    }
    if (path === '/api/research/capabilities') return send({ stack: 'postgres', researchMemory: true, recall: features, answerRating: features });
    if (path === '/api/credits') return send({ remaining: 8, disabled: false });
    if (path === '/api/research/memory') return send({ text: '手动研究笔记', updatedAt: now });
    if (path === '/api/research/conversations') return send({ conversations: [] });
    if (path.startsWith('/api/research/conversations/')) return send({ conversation: { id: path.split('/').at(-1), title: '复盘', context: {} }, jobs });
    return route.fulfill({ status: 404, json: { error: `Unmocked: ${path}` } });
  });
  return adminRequests;
}

test('普通用户直达运行页被拒绝且不请求后台数据', async ({ page }) => {
  const requests = await mockPlatform(page, 'user');
  await page.goto('/operations');
  await expect(page.getByText('仅管理员可访问')).toBeVisible();
  await expect(page.getByText('研究效果')).toHaveCount(0);
  await capture(page, 'denied');
  expect(requests).toEqual([]);
});

test('管理员查看结算和评价覆盖、按维度切换、展开追踪及切换周期', async ({ page }) => {
  await mockPlatform(page, 'admin');
  await page.goto('/operations');
  const report = page.getByRole('region', { name: '研究效果' });
  const table = (name: string) => report.getByRole('table', { name });
  await expect(table('按模型')).toContainText('model-7d');
  for (const text of ['成功率 87.5%', '¥1.25', '结算覆盖 7 / 8', '75%', '已评价 4', '50%', '2 条主观评价，非准确率']) {
    await expect(report).toContainText(text);
  }
  for (const [name, value] of [['按用户', '用户#78ab'], ['按工具', 'daily_price'], ['按模型', 'model-7d']]) {
    await report.getByRole('button', { name }).click();
    await expect(table(name)).toContainText(value);
  }
  const step = report.getByText(/trace_step_56/);
  await expect(step).toBeHidden();
  await report.getByText(traceId).click();
  await expect(step).toBeVisible();
  await capture(page, 'admin');
  await page.setViewportSize(mobile);
  for (const days of [1, 30]) {
    await report.getByRole('button', { name: `近 ${days} 天` }).click();
    await expect(table('按模型')).toContainText(`model-${days}d`);
  }
  await expect(step).toBeHidden();
  await report.getByText(traceId).click();
  await expect(step).toBeVisible();
  await capture(page, 'admin-mobile');
});

async function openMemory(page: Page) {
  await page.getByRole('button', { name: '研究记忆', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '研究记忆' });
  await expect(dialog.getByRole('textbox', { name: '研究记忆', exact: true })).toHaveValue('手动研究笔记');
  return dialog;
}

test('移动端自动记忆可开关、修改、逐条删除及清空，不影响手动笔记', async ({ page }) => {
  await page.setViewportSize(mobile);
  await mockPlatform(page, 'user');
  await page.route('**/api/research/jobs/*/rating', route => route.fulfill({ json: { rating: null } }));
  let enabled = false;
  let items = [
    { id: 'pref', kind: 'preference', text: '我偏好短线', updatedAt: now, expiresAt: null },
    { id: 'topic', kind: 'episode', text: '关注 600519', updatedAt: now, expiresAt: '2027-01-18T08:00:00Z' },
  ];
  const writes: unknown[] = [];
  await page.route('**/api/research/recall**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') {
      expect(req.headers()['x-app-request']).toBe('stock-web');
      const body = req.postDataJSON();
      writes.push([req.method(), path, body]);
      if (req.method() === 'PUT' && path === recall) enabled = body.enabled;
      else if (req.method() === 'PUT') items = items.map(item => path === `${recall}/${item.id}` ? { ...item, text: body.text } : item);
      else if (req.method() === 'DELETE') items = items.filter(item => path !== recall && path !== `${recall}/${item.id}`);
    }
    return route.fulfill({ json: { enabled, items } });
  });
  await page.goto('/analysis');
  const dialog = await openMemory(page);
  const panel = dialog.getByRole('region', { name: '自动记忆' });
  const toggle = panel.getByRole('switch');
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await capture(page, 'recall-mobile');
  await panel.getByRole('button', { name: '编辑' }).first().click();
  const editor = panel.getByRole('textbox', { name: '编辑自动记忆' });
  const save = panel.getByRole('button', { name: '保存修改' });
  await editor.fill('股'.repeat(161));
  await expect(save).toBeDisabled();
  await editor.fill('我偏好长线');
  await save.click();
  await expect(panel.getByText('我偏好长线')).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  page.on('dialog', prompt => prompt.accept());
  await panel.getByRole('button', { name: '删除' }).first().click();
  await expect(panel.getByText('我偏好长线')).toHaveCount(0);
  await expect(panel.getByText('关注 600519')).toBeVisible();
  await panel.getByRole('button', { name: '清空自动记忆' }).click();
  await expect(panel.getByText('暂无自动记忆')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: '研究记忆' })).toHaveValue('手动研究笔记');
  expect(writes).toEqual([
    ['PUT', recall, { enabled: true }], ['PUT', `${recall}/pref`, { text: '我偏好长线' }],
    ['PUT', recall, { enabled: false }], ['DELETE', `${recall}/pref`, null], ['DELETE', recall, null],
  ]);
});

test('未启用新能力时保留手动记忆，不请求自动记忆或评价', async ({ page }) => {
  await mockPlatform(page, 'user', false);
  const requests: string[] = [];
  page.on('request', req => {
    if (req.url().includes(recall) || req.url().endsWith('/rating')) requests.push(req.url());
  });
  await page.goto('/analysis');
  await expect(page.getByText('带工具回答')).toBeVisible();
  await expect(page.getByRole('button', { name: /评价回答|有帮助|没帮助/ })).toHaveCount(0);
  const dialog = await openMemory(page);
  await expect(dialog.getByText('自动记忆')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('评价绑定回答，仅有工具时可选填工具意见，支持修改和撤销', async ({ page }) => {
  await mockPlatform(page, 'user');
  const ratings = new Map<string, { useful: boolean; toolsOk: boolean | null }>();
  const writes: unknown[] = [];
  await page.route('**/api/research/jobs/*/rating', route => {
    const req = route.request();
    const id = new URL(req.url()).pathname.split('/').at(-2)!;
    if (req.method() !== 'GET') {
      expect(req.headers()['x-app-request']).toBe('stock-web');
      writes.push([id, req.method(), req.postDataJSON()]);
      if (req.method() === 'PUT') ratings.set(id, req.postDataJSON());
      if (req.method() === 'DELETE') ratings.delete(id);
    }
    return route.fulfill({ json: { rating: ratings.get(id) ?? null } });
  });
  await page.goto('/analysis');
  const plain = page.locator('.chat-turn').filter({ hasText: '无工具回答' });
  const lookup = page.locator('.chat-turn').filter({ hasText: '带工具回答' });
  await plain.getByRole('button', { name: '评价回答' }).click();
  await plain.getByRole('button', { name: '没帮助' }).click();
  await expect(plain.getByText('评价已保存')).toBeVisible();
  await expect(plain.getByRole('button', { name: /合适/ })).toHaveCount(0);
  await lookup.getByRole('button', { name: '评价回答' }).click();
  await lookup.getByRole('button', { name: '有帮助' }).click();
  const opinion = lookup.getByRole('button', { name: '不合适' });
  await opinion.click();
  await expect(opinion).toHaveAttribute('aria-pressed', 'true');
  await expect(plain.getByRole('button', { name: '没帮助' })).toHaveAttribute('aria-pressed', 'true');
  await opinion.scrollIntoViewIfNeeded();
  await capture(page, 'feedback');
  await page.reload();
  await lookup.getByRole('button', { name: '评价回答' }).click();
  await expect(opinion).toHaveAttribute('aria-pressed', 'true');
  await lookup.getByRole('button', { name: '撤销评价' }).click();
  await expect(lookup.getByText('评价已撤销')).toBeVisible();
  await expect(opinion).toHaveCount(0);
  expect(writes).toEqual([
    ['plain', 'PUT', { useful: false, toolsOk: null }],
    ['lookup', 'PUT', { useful: true, toolsOk: null }],
    ['lookup', 'PUT', { useful: true, toolsOk: false }],
    ['lookup', 'DELETE', null],
  ]);
});
