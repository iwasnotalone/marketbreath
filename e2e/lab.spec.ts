/// <reference types="node" />
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

// 「AI 实验室」两条硬约束的回归：
//   1. 页面没有任何参数选择控件（no select / no input[type=number]）；
//   2. 代码绝不自动执行——对话只发 messages；只有点「开始研究」后才 confirm → script → run。
// 全部模型与沙箱调用都用固定假响应 mock，不消耗模型额度、不碰真实会话与沙箱。

const LAB = '**/api/research/lab/**';
const KINDS = ['confirm', 'script', 'run', 'messages'] as const;
type Kind = (typeof KINDS)[number];
// 对话轮次的两种合法结局：追问（默认）或研究方案。
type ReplyKind = Kind | 'plan';

const conversationId = 'c0000000-0000-4000-8000-000000000001';

const plan = {
  question: '缩量回踩 20 日均线后，随后 10 个交易日收盘收益是否为正？',
  universe: '沪深 A 股中当日成交额前 500 名，剔除 ST 与上市不足 60 个交易日的股票',
  period: '2025-01-02 至 2026-11-28（按数据快照实际覆盖）',
  methodology: '前复权收盘价；成交量低于前 5 日均量 70% 且收盘价距 20 日均线 ±1% 内记为回踩；以回踩日次一交易日开盘买入，持有 10 根有效日线，收益口径为收盘对买入价。',
  outputs: ['达标率与收益分布表', '按成交额分层的对比表'],
  market: { symbols: ['600036', '000300.CSI'], start: '2025-01-02', end: '2026-11-28' },
  limits: ['样本为当前股票池回溯，存在幸存者偏差', '回踩定义对均线参数敏感'],
  confirmed: false,
  confirmedAt: null,
  scriptHash: null,
  status: 'proposed',
};

const questions = ['样本只取沪深主板，还是包含创业板与科创板？', '「回踩」是收盘价触线，还是盘中最低价触线算？'];

const runError = '沙箱报错：NameError: name "shadow_bias" is not defined';

const userText = '缩量回踩 20 日均线后，未来 10 天的表现怎么样？';
const created = { conversation: { id: conversationId, mandate: userText, modelProvider: 'deepseek', plan: null, steps: [], createdAt: '2026-12-14T09:00:00.000Z' } };

// 固定假响应，结构对齐 server/lab.mjs（201 新建/对话、200 确认、201 脚本、422 执行失败）。
function reply(kind: ReplyKind): { status: number; body: unknown } {
  switch (kind) {
    case 'messages': return { status: 201, body: { node: 'questions', step: 1, questions, content: questions.join('\n') } };
    case 'plan': return { status: 201, body: { node: 'plan', step: 1, plan, content: plan.question } };
    case 'confirm': return { status: 200, body: { plan: { ...plan, confirmed: true, confirmedAt: '2026-12-14T09:05:00.000Z', status: 'confirmed' }, step: 2 } };
    case 'script': return { status: 201, body: { step: 3, codeHash: 'a'.repeat(64) } };
    case 'run': return { status: 422, body: { run: { id: 'run-1', ok: false, error: runError, codeHash: 'a'.repeat(64), snapshotVersion: '0123456789abcdef0123456789abcdef', ranAt: '2026-12-14T09:05:30.000Z', durationMs: 1200 } } };
  }
}

// 会话回放：与「本轮刚发出消息」一致，避免页面挂载后的恢复请求把刚收到的对话覆盖成空。
function replay(messagesAs: ReplyKind) {
  const answered = reply(messagesAs);
  const { body } = answered;
  const node = body as { node: string; step: number; questions?: string[]; content?: string; plan?: unknown };
  return { status: 200, body: { conversation: { ...created.conversation, plan: node.plan ?? null, steps: [{ node: 'user', step: 1, content: userText }, { ...node, step: 2 }] } } };
}

// 拦截全部实验室接口：写请求一律返回固定假响应，绝不触达真实模型与沙箱；
// GET 只做会话回放。state.seen 记录该会话是否已收到本轮的对话响应。
async function mockLab(page: Page, messagesAs: ReplyKind = 'messages') {
  const state = { seen: false };
  await page.route(LAB, route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      // 页面挂载时若本地已有会话 id 会先回放；尚未对话则如实回 404（会话不存在）。
      const { status, body } = state.seen ? replay(messagesAs) : { status: 404, body: { error: '研究会话不存在' } };
      return route.fulfill({ status, json: body as object });
    }
    const kind = KINDS.find(k => path.endsWith('/' + k));
    if (!kind) return route.fulfill({ status: 201, json: created });
    if (kind === 'messages') state.seen = true;
    const { status, body } = reply(kind === 'messages' ? messagesAs : kind);
    return route.fulfill({ status, json: body as object });
  });
}

// 记录每一次「写」实验室接口的请求（按到达顺序）；未识别的路径也记下来，便于断言失败时定位。
// 只记「对话之后」才可能出现的四段动作：新建会话（POST /conversations）是发送消息本身的载体，不算在内。
function record(page: Page) {
  const calls: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/research/lab/') || request.method() === 'GET') return;
    calls.push(KINDS.find(k => url.pathname.endsWith('/' + k)) ?? `unexpected ${url.pathname}`);
  });
  return () => calls.filter(call => call !== 'unexpected /api/research/lab/conversations');
}

// 实验室从空会话开始：清掉可能残留的会话 id，保证每个用例的请求序列都从「发送」这一刻开始计。
async function openLab(page: Page) {
  await page.goto('/analysis?lab=reverse');
  await expect(page.getByRole('heading', { level: 1, name: 'AI 量化研究室', exact: true })).toBeVisible();
  await expect(page.locator('.lb h2', { hasText: 'AI 实验室' })).toBeVisible();
  // 实验室挂载时会按本地保存的会话 id 回放一次（StrictMode 下可能补一次），该回放会把刚收到的
  // 消息覆盖成历史内容；这里先在挂载后清掉 id，再刷新，保证后续请求序列只来自用户操作。
  await page.evaluate(() => { localStorage.removeItem('lab-conversation-v1'); window.location.reload(); });
  await expect(page.locator('.lb').getByText('好问题不需要填表。')).toBeVisible();
  await expect(page.locator('.lb-error')).toHaveCount(0);
}

// 填写并发送：等输入框可编辑、发送按钮可点击后再操作（恢复流程会让它们短暂禁用）。
async function speak(page: Page, text: string) {
  const input = page.locator('.lb textarea');
  await expect(input).toBeEditable();
  await input.fill(text);
  const send = page.getByRole('button', { name: '发送', exact: true });
  await expect(send).toBeEnabled();
  await send.click();
}

const startResearch = (page: Page) => page.getByRole('button', { name: '开始研究', exact: true });

test('实网全程：最新成交额前500与沪深300，刷新后保留结果',async({page})=>{
  test.skip(process.env.LAB_LIVE_500!=='1','需启用真实行情与模型调用');
  test.setTimeout(650000);
  const actions=record(page);
  await openLab(page);
  const message='请直接给研究方案。用最新沪深A股成交额前500只，研究2025-07-01至2026-12-11前复权收盘价震荡向上的股票。要求完整匹配沪深300交易日期，收益为正且跑赢沪深300，最大回撤不超过40%，年化波动率不超过60%，至少两次回撤超过2%再创新高。输出有效数、剔除数、入选数和明细，说明事后筛选偏差。';
  await speak(page,message);
  await expect(page.getByTestId('lab-plan').or(page.locator('.lb-error'))).toBeVisible({timeout:130000});
  await expect(page.getByTestId('lab-plan')).toContainText('沪深最新成交额前500只');
  const result=page.getByTestId('lab-result');
  const response=page.waitForResponse(r=>r.url().endsWith('/run'),{timeout:580000});
  await startResearch(page).click();
  await expect(result.or(page.locator('.lb-error'))).toBeVisible({timeout:580000});
  expect(await page.locator('.lb-error').allTextContents()).toEqual([]);
  const {run}=await (await response).json();
  expect(run.ok).toBe(true);
  expect(run.snapshot.coverage).toHaveLength(500);
  expect(run.snapshot.coverage.map((c:{rank:number})=>c.rank)).toEqual(Array.from({length:500},(_,i)=>i+1));
  expect(run.snapshot.symbols['000300.CSI']).toBeTruthy();
  expect(actions()).toEqual(['messages','confirm','script','run']);
  console.log(run.summary);
  await page.reload();
  await expect(result).toContainText(run.summary.slice(0,20),{timeout:15000});
});

async function checkWidth(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('入口与无参数表单：直接打开 AI 实验室，进入实验室后没有任何 select / number 控件', async ({ page }) => {
  await mockLab(page);
  const actions = record(page);
  await page.goto('/analysis?lab=reverse');
  await expect(page.getByRole('heading', { level: 1, name: 'AI 量化研究室', exact: true })).toBeVisible();
  await expect(page.getByText(/案例反推|以形选股/)).toHaveCount(0);
  await openLab(page);
  // 核心要求：实验室主体里没有参数选择框，也没有数字输入。
  await expect(page.locator('.lb')).toHaveCount(1);
  await expect(page.locator('.lb select')).toHaveCount(0);
  await expect(page.locator('.lb input[type="number"]')).toHaveCount(0);
  await expect(page.locator('.lb input')).toHaveCount(0);
  await expect(page.locator('.lab-switch')).toHaveCount(0);
  // 唯一的输入面是自由文本。
  await expect(page.locator('.lb textarea')).toHaveCount(1);
  expect(actions()).toEqual([]);
});

test('对话只发 messages：伪造追问不会触发 confirm / script / run', async ({ page }) => {
  await mockLab(page);
  const actions = record(page);
  await openLab(page);
  await speak(page, userText);
  const lab = page.locator('.lb');
  // 追问与页签、标题同名文本不能混淆，按内容断言：两条问题都原样出现，方案卡不出现。
  for (const question of questions) await expect(lab.getByText(question, { exact: true })).toHaveCount(1);
  await expect(lab.getByText('在下方直接回答即可，不用改任何设置。')).toBeVisible();
  await expect.poll(() => actions()).toEqual(['messages']);
  // 等追问渲染稳定后再观察，确认没有后续自动请求、也没有生成操作入口。
  await page.waitForTimeout(600);
  expect(actions()).toEqual(['messages']);
  await expect(page.getByTestId('lab-plan')).toHaveCount(0);
  await expect(startResearch(page)).toHaveCount(0);
  await expect(lab.locator('pre')).toHaveCount(0);
});

test('方案必须人工确认：卡片出现时不执行，点「开始研究」后才 confirm → script → run', async ({ page }) => {
  await mockLab(page, 'plan');
  const actions = record(page);
  await openLab(page);
  await speak(page, userText);
  const card = page.getByTestId('lab-plan');
  await expect(card).toBeVisible();
  for (const text of [plan.question, plan.universe, plan.period, plan.outputs[0], plan.limits[0]]) {
    await expect(card.getByText(text, { exact: false })).toBeVisible();
  }
  await expect(card.getByText('口径与方法')).toBeVisible();
  await expect(card.getByText('联网日线')).toBeVisible();
  await expect(card.getByText(/600036、000300.CSI/)).toBeVisible();
  await expect(startResearch(page)).toBeEnabled();
  await expect(card.getByText('点「开始研究」后按方案取数、生成脚本并执行。')).toBeVisible();
  // 方案已渲染，但什么都没执行。
  await page.waitForTimeout(600);
  expect(actions()).toEqual(['messages']);
  // 人工确认后才出现三段式，且顺序固定。
  await startResearch(page).click();
  await expect(page.getByText('脚本已生成并落库')).toBeVisible();
  await expect(page.locator('.lb-result')).toBeVisible();
  await expect.poll(() => actions()).toEqual(['messages', 'confirm', 'script', 'run']);
  expect(actions()).toEqual(['messages', 'confirm', 'script', 'run']);
});

test('失败如实展示：沙箱报错原文可见，且不出现「完成」「成功」', async ({ page }) => {
  await mockLab(page, 'plan');
  const actions = record(page);
  await openLab(page);
  await speak(page, userText);
  await startResearch(page).click();
  const failed = page.locator('.lb-result.lb-failed');
  await expect(failed).toBeVisible();
  await expect(failed.getByRole('heading', { name: /执行失败/ })).toBeVisible();
  await expect(failed.locator('pre')).toHaveText(runError);
  await expect(page.locator('.lb')).toContainText(runError);
  await expect(page.getByTestId('lab-result')).toHaveCount(0);
  // 「完成」「成功」只能是页面否定式说明（「没有生成「完成」结果」），不允许出现肯定结论：
  // 错误卡与方案区里除了那一条否定说明之外，没有别的完成/成功字样。
  const denied = '失败不兜底：没有换数据、没有补值，也没有生成「完成」结果。';
  await expect(failed.getByText(denied)).toHaveCount(1);
  for (const node of [failed, page.getByTestId('lab-plan')]) {
    const text = (await node.innerText()).replace(denied, '');
    expect(text).not.toContain('完成');
    expect(text).not.toContain('成功');
  }
  // 失败就是失败：没有成功结果卡，也没有重复生成。
  expect(actions()).toEqual(['messages', 'confirm', 'script', 'run']);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`双端无横向溢出并截图 (${viewport.width})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockLab(page, 'plan');
    await openLab(page);
    await checkWidth(page);
    await speak(page, userText);
    await expect(page.getByTestId('lab-plan')).toBeVisible();
    await checkWidth(page);
    await startResearch(page).click();
    await expect(page.locator('.lb-result.lb-failed')).toBeVisible();
    await checkWidth(page);
    await page.screenshot({ path: `artifacts/lab-${viewport.width}.png`, fullPage: true });
  });
}
