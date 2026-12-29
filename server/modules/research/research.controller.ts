import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { getResearchService, analysisSchema } from './research.service.ts';
import { sessionUser } from '../auth/sqlite-session.repository.ts';
import type { AuthRequest } from '../auth/auth.types.ts';

type SignedRequest = Request<Record<string, string>, unknown, unknown> & { user: { id: string } };

// 沿用 server/research.mjs 的失败收敛：Zod 错误 400，带 status 的业务错误透出，其余 500。
function fail(res: Response, error: unknown): void {
  const status = error instanceof z.ZodError ? 400
    : (error && typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 500);
  res.status(status).json({
    error: error instanceof z.ZodError
      ? error.issues.map(x => x.message).join('；')
      : ((error as { message?: unknown } | null)?.message || String(error)),
  });
}

export class ResearchController {
  // 惰性取得单例：仅在首次处理研究请求时打开 SQLite 存储并 recover，避免模块加载/测试引导时打开数据库。
  private get service() { return getResearchService(); }

  // research 自身写保护（JSON + Origin），只作用于写请求；与 module configure 的 protectWrite/requireAuth 叠加。
  private writeGuard(req: Request, res: Response): boolean {
    if (!req.is('application/json')) { res.status(415).json({ error: '请使用 JSON 请求' }); return false; }
    const origin = req.get('Origin');
    if (origin) {
      let host: string;
      try { host = new URL(origin).hostname; } catch { res.status(403).json({ error: '来源无效' }); return false; }
      if (host !== req.hostname) { res.status(403).json({ error: '不接受跨站写入' }); return false; }
    }
    return true;
  }

  stats(req: SignedRequest, res: Response) { res.json(this.service.stats(req.user.id)); }
  capabilities(_req: SignedRequest, res: Response) { res.json(this.service.capabilities()); }
  conversations(req: SignedRequest, res: Response) { res.json(this.service.conversations(req.user.id)); }

  conversation(req: SignedRequest, res: Response) {
    if (!z.string().uuid().safeParse(req.params.id).success) return res.status(400).json({ error: '会话编号无效' });
    const conversation = this.service.conversation(req.params.id);
    if (conversation && conversation.ownerId !== req.user.id) return res.status(404).json({ error: 'Conversation not found' });
    res.json({ conversation, jobs: this.service.conversationJobs(req.params.id) });
  }

  jobs(req: SignedRequest, res: Response) {
    const kind = req.query.kind;
    if (!['analysis', 'backtest'].includes(kind as string)) return res.status(400).json({ error: '任务类型无效' });
    res.json(this.service.list(kind as string, req.user.id));
  }

  job(req: SignedRequest, res: Response) {
    const job = this.service.get(req.params.id);
    if (!job || job.ownerId !== req.user.id) return res.status(404).json({ error: 'Task not found' });
    res.json(job);
  }

  async marketData(req: SignedRequest, res: Response) {
    const job = this.service.get(req.params.id);
    if (!job || job.ownerId !== req.user.id) return res.status(404).json({ error: 'Task not found' });
    try { res.json(await this.service.marketData(req.params.id)); }
    catch (e) { res.status((e as { status?: number }).status || 500).json({ error: (e as Error).message }); }
  }

  events(req: SignedRequest, res: Response) {
    const job = this.service.get(req.params.id);
    if (!job || job.ownerId !== req.user.id) return res.status(404).json({ error: 'Task not found' });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let cursor = Number(req.get('Last-Event-ID') || 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0) cursor = 0;
    const timer = setInterval(() => {
      if (!sessionUser(req as unknown as AuthRequest)) { clearInterval(timer); res.end(); return; }
      for (const event of this.service.events(req.params.id, cursor)) {
        res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
        cursor = event.seq;
      }
      const current = this.service.get(req.params.id);
      if (current && ['completed', 'failed', 'cancelled'].includes(current.status)) { clearInterval(timer); res.end(); return; }
      if (!res.writableEnded) res.write(': heartbeat\n\n');
    }, 500);
    req.on('close', () => clearInterval(timer));
  }

  analysis(req: SignedRequest, res: Response) {
    if (!this.writeGuard(req, res)) return;
    const parsed = analysisSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(x => x.message).join('；') });
    try {
      const existing = this.service.conversation(parsed.data.conversationId);
      if (existing && existing.ownerId !== req.user.id) return res.status(404).json({ error: 'Conversation not found' });
      this.service.storeInstance().saveConversation(parsed.data.conversationId, parsed.data, req.user.id);
      const job = this.service.submitAnalysis(req.user.id, parsed.data, '任务已保存，等待计算');
      res.status(202).json(job);
    } catch (error) { fail(res, error); }
  }

  async chat(req: SignedRequest, res: Response) {
    if (!this.writeGuard(req, res)) return;
    try {
      const job = await this.service.chat(req.user.id, req.body);
      res.status(202).json(job);
    } catch (error) { fail(res, error); }
  }

  cancel(req: SignedRequest, res: Response) {
    if (!this.writeGuard(req, res)) return;
    const job = this.service.get(req.params.id);
    if (!job || job.ownerId !== req.user.id) return res.status(404).json({ error: 'Task not found' });
    try { res.json(this.service.cancel(req.params.id)); }
    catch (error) { fail(res, error); }
  }
}
Controller('api/research')(ResearchController);

const proto = ResearchController.prototype;
function route(name: keyof ResearchController, method: MethodDecorator) {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  Req()(proto, name, 0);
  Res()(proto, name, 1);
  method(proto, name, descriptor);
}
route('stats', Get('stats'));
route('capabilities', Get('capabilities'));
route('conversations', Get('conversations'));
route('conversation', Get('conversations/:id'));
route('jobs', Get('jobs'));
route('job', Get('jobs/:id'));
route('marketData', Get('jobs/:id/market-data'));
route('events', Get('jobs/:id/events'));
route('analysis', Post('analysis'));
route('chat', Post('chat'));
route('cancel', Post('jobs/:id/cancel'));
