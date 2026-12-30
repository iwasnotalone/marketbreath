import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ResearchStore } from './sqlite-research.repository.ts';
import { marketDataForJob } from '../backtest/market.repository.ts';
import { calculateAi } from '../backtest/execution.service.ts';
import { meteredAnswer } from '../../platform/billing.mjs';
import { modelConfig, modelOptions } from './chat-models.ts';
import { resolveStock, conversationHistory, ruleReply, chatSystemPrompt } from './chat-context.ts';
import { mainBoardPattern, analysisPattern, analysisScope } from './stock-scope.ts';
import { backtestSchema } from '../../platform/schemas.mjs';
import type { Job } from './sqlite-research.types.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dataDir = process.env.DATA_DIR || path.join(root, 'data');

const symbol = z.string().regex(mainBoardPattern, '回测目前仅支持沪深主板普通 A 股代码');
const analysisSymbol = z.string().regex(analysisPattern, `股票分析支持${analysisScope}代码`);
const date = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v, '日期无效');
const common = { symbol, capital: z.number().min(1000).max(100000000) };
export const analysisSchema = z.object({ ...common, symbol: analysisSymbol, asOf: date, riskPct: z.number().min(0.1).max(2), question: z.string().trim().min(1).max(2000), conversationId: z.string().uuid() });
const chatSchema = z.object({ modelProvider: z.enum(['deepseek', 'chatgpt']).optional(), question: z.string().trim().min(1).max(2000), conversationId: z.string().uuid(), symbol: z.union([analysisSymbol, z.literal('')]).optional(), asOf: date.optional(), capital: z.number().min(1000).max(100000000).optional(), riskPct: z.number().min(0.1).max(2).optional() });

type Fail = Error & { status?: number };
const fail = (status: number, message: string): Fail => Object.assign(new Error(message), { status });
// Computed analysis/backtest results are produced by untyped Python/worker and model
// boundaries; keep the shape loose here and narrow at the serialization edge.
type Result = Record<string, any>;
type HistoryTurn = { question: string; answer: string; symbol: string | null; asOf: string | null };

export class ResearchService {
  private readonly store: ResearchStore;
  private readonly queue: string[] = [];
  private active: { id: string; controller: AbortController } | null = null;

  constructor() {
    mkdirSync(dataDir, { recursive: true });
    this.store = new ResearchStore(path.join(dataDir, 'research.sqlite'));
    this.store.recover();
  }

  private modelReady = (provider?: string) => Boolean(modelConfig(provider).key);
  private modelName = (provider?: string) => modelConfig(provider).model;
  private broadcast = (id: string, type: string, payload: unknown) => this.store.event(id, type, payload);

  private cachedUniverse() {
    try {
      const directory = path.join(dataDir, 'research-cache');
      const file = readdirSync(directory).filter(x => /^universe-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().at(-1);
      return file ? JSON.parse(readFileSync(path.join(directory, file), 'utf8')) as Array<{ code: string; name: string }> : [];
    } catch { return []; }
  }

  private calculate(job: { id: string; kind: string; input: Record<string, unknown> }, signal: AbortSignal): Promise<Result> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'), [path.join(root, 'scripts/research_worker.py')], { cwd: root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', DATA_DIR: dataDir }, stdio: ['pipe', 'pipe', 'pipe'] });
      let result: Result | undefined, error: string | undefined, stderr = '';
      const abort = () => child.kill();
      signal.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => { error = '行情采集或计算超时（180 秒）'; child.kill(); }, 180000);
      createInterface({ input: child.stdout }).on('line', line => {
        try {
          const event = JSON.parse(line) as { event: string; result?: Result; message?: string };
          if (event.event === 'result') result = event.result;
          else if (event.event === 'error') error = event.message;
          else if (event.event === 'progress') this.broadcast(job.id, 'progress', { message: event.message });
        } catch { /* Upstream progress output is not a product event. */ }
      });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
      child.on('error', err => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('无法启动 Python，请检查 PYTHON_BIN 与依赖：' + err.message)); });
      child.on('close', code => {
        clearTimeout(timer); signal.removeEventListener('abort', abort);
        if (signal.aborted) return reject(new Error('任务已取消'));
        if (code !== 0 || !result) { console.error('Python job failed', job.id, stderr); return reject(new Error(error || 'Python 计算失败，请查看服务日志')); }
        resolve(result);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ kind: job.kind, input: job.input }));
    });
  }

  private async interpret(job: Job, result: Result, signal: AbortSignal) {
    const history = conversationHistory(this.store.conversationJobs(String(job.input.conversationId)), job) as HistoryTurn[];
    const { chart: _chart, ...facts } = result;
    if (!job.ownerId) throw new Error('缺少任务所属账号，无法计费');
    const response = await meteredAnswer(job.ownerId, 'analysis', chatSchema.shape.modelProvider.parse(job.input.modelProvider) ?? 'deepseek', [
      { role: 'system', content: chatSystemPrompt + ' 如提供了规则检查结果，不得改变检查结论；仓位只基于提供的资金与空仓假设。' },
      ...history.flatMap((turn: HistoryTurn) => [{ role: 'user', content: turn.question }, { role: 'assistant', content: `[此前分析对象 ${turn.symbol || '未指定'}，数据日期 ${turn.asOf || '未查询'}]\n${turn.answer}` }]),
      { role: 'user', content: JSON.stringify({ question: job.input.question, computedFacts: facts }) },
    ], signal, (text: string) => this.broadcast(job.id, 'token', { text }));
    return response.value;
  }

  private async pump(): Promise<void> {
    if (this.active || !this.queue.length) return;
    const id = this.queue.shift()!, job = this.store.get(id);
    if (job?.status !== 'queued') return this.pump();
    const controller = new AbortController();
    this.active = { id, controller };
    this.store.update(id, 'running');
    this.broadcast(id, 'progress', { message: '任务已开始' });
    try {
      const input = job.input as Record<string, unknown>;
      if (job.kind === 'analysis' && input.clarification) {
        const result = { type: 'message', aiMode: 'rules', narrative: input.clarification };
        this.store.update(id, 'completed', result);
        this.broadcast(id, 'completed', { job: this.store.get(id) });
        return;
      }
      const chatting = job.kind === 'analysis' && input.mode === 'chat';
      if (chatting && !this.modelReady(String(input.modelProvider))) throw new Error('所选模型服务尚未配置。');
      const result: Result = chatting
        ? { type: 'message' }
        : job.kind === 'backtest' && input.strategyType === 'ai'
          ? await calculateAi(job, controller.signal, (message: string) => this.broadcast(id, 'progress', { message }))
          : await this.calculate(job, controller.signal);
      if (job.kind === 'analysis') {
        this.broadcast(id, 'analysis', { result });
        result.aiMode = this.modelReady(String(input.modelProvider)) ? modelConfig(String(input.modelProvider)).id : 'rules';
        if (this.modelReady(String(input.modelProvider))) {
          this.broadcast(id, 'progress', { message: chatting ? '正在结合对话生成回复' : '确定性计算完成，所选模型正在解释结果' });
          try {
            result.narrative = await this.interpret(job, result, controller.signal);
            result.model = this.modelName(String(input.modelProvider));
          } catch (error) {
            if (controller.signal.aborted || chatting) throw error;
            result.aiMode = 'rules';
            result.modelError = '所选模型调用失败，保留程序计算结果；请检查服务端配置或额度';
            this.broadcast(id, 'model_error', { message: result.modelError });
            console.error('Model failed', job.id, (error as Error)?.message);
          }
        }
        if (!result.narrative) result.narrative = ruleReply(String(input.question), result);
      }
      if (controller.signal.aborted) throw new Error('任务已取消');
      this.store.update(id, 'completed', result);
      this.broadcast(id, 'completed', { job: this.store.get(id) });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      this.store.update(id, cancelled ? 'cancelled' : 'failed', null, cancelled ? '用户取消了任务' : (error as Error).message);
      this.broadcast(id, cancelled ? 'cancelled' : 'failed', { message: cancelled ? '任务已取消' : (error as Error).message });
    } finally {
      this.active = null;
      void this.pump();
    }
  }

  private enqueue(kind: string, input: Record<string, unknown>, owner: string, queuedMessage: string) {
    if (this.queue.length >= 4) throw fail(429, '任务队列已满，请等待当前任务完成');
    const id = this.store.create(kind, input, owner);
    this.broadcast(id, 'queued', { message: queuedMessage });
    this.queue.push(id);
    void this.pump();
    return this.store.get(id)!;
  }

  submitBacktest(owner: string, input: Record<string, unknown>) {
    return this.enqueue('backtest', input, owner, '任务已保存，等待计算');
  }

  submitAnalysis(owner: string, input: Record<string, unknown>, queuedMessage: string) {
    return this.enqueue('analysis', input, owner, queuedMessage);
  }

  async chat(owner: string, body: unknown) {
    const parsed = chatSchema.safeParse(body);
    if (!parsed.success) throw fail(400, parsed.error.issues.map(x => x.message).join('；'));
    const input = parsed.data;
    const existing = this.store.conversation(input.conversationId);
    if (existing && existing.ownerId !== owner) throw fail(404, 'Conversation not found');
    if (this.store.conversationJobs(input.conversationId).some(x => ['queued', 'running'].includes(x.status))) throw fail(409, '当前会话还有回复正在生成，请等待或停止后再发送');
    const saved = this.store.conversation(input.conversationId)?.context || {};
    const resolution = resolveStock(String(input.question), (input.symbol as string | null | undefined) || (saved.symbol as string | null | undefined), this.cachedUniverse()) as { symbol?: string; clarification?: string; mode?: string };
    const next = {
      modelProvider: input.modelProvider || saved.modelProvider || 'deepseek',
      question: input.question,
      conversationId: input.conversationId,
      asOf: input.asOf || saved.asOf || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
      capital: input.capital ?? saved.capital ?? 100000,
      riskPct: input.riskPct ?? saved.riskPct ?? 0.5,
      ...resolution,
    } as Record<string, unknown>;
    this.store.saveConversation(input.conversationId, { ...next, symbol: next.symbol || saved.symbol || '' }, owner);
    return this.enqueue('analysis', next, owner, next.clarification ? '正在确认分析对象' : '正在准备行情与对话上下文');
  }

  cancel(id: string) {
    const job = this.store.get(id);
    if (!job) throw fail(404, '任务不存在');
    if (this.active?.id === job.id) this.active.controller.abort();
    else if (job.status === 'queued') {
      this.store.update(job.id, 'cancelled', null, '用户取消');
      this.broadcast(job.id, 'cancelled', { message: '任务已取消' });
    }
    return { ok: true };
  }

  stats(owner: string) { return this.store.stats(owner); }
  capabilities() {
    return { models: modelOptions(), knowledge: true, knowledgeIndexing: false, stack: 'sqlite', modelConfigured: this.modelReady(), model: this.modelName(), provider: 'DeepSeek', dataSource: 'AKShare', mode: 'after-close', maxConcurrentJobs: 1 };
  }
  conversations(owner: string) { return { conversations: this.store.conversations(owner) }; }
  conversation(id: string) { return this.store.conversation(id); }
  conversationJobs(id: string) { return this.store.conversationJobs(id); }
  list(kind: string, owner: string) { return { jobs: this.store.list(kind, owner) }; }
  get(id: string) { return this.store.get(id); }
  events(id: string, after = 0) { return this.store.events(id, after); }
  async marketData(id: string) { return marketDataForJob(this.store.get(id) as never); }
  recover() { this.store.recover(); }
  close() { this.store.close(); }
  storeInstance() { return this.store; }
}

let service: ResearchService | null = null;
export function getResearchService(): ResearchService {
  return service ??= new ResearchService();
}

export { backtestSchema };
