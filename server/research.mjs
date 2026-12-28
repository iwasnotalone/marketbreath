import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, sessionUser } from './auth.mjs';
import { getResearchService, analysisSchema } from './modules/research/research.service.ts';
import { backtestSchema } from './platform/schemas.mjs';

export { analysisSchema, backtestSchema };

const service = getResearchService();

function fail(res, error) {
  const status = error instanceof z.ZodError ? 400 : (error && typeof error.status === 'number' ? error.status : 500);
  res.status(status).json({ error: error instanceof z.ZodError ? error.issues.map(x => x.message).join('；') : (error?.message || String(error)) });
}

const router = Router();
router.use(requireAuth);

router.get('/stats', (req, res) => res.json(service.stats(req.user.id)));
router.get('/capabilities', (_req, res) => res.json(service.capabilities()));
router.get('/conversations', (req, res) => res.json(service.conversations(req.user.id)));

router.use('/conversations/:id', (req, res, next) => {
  const c = service.conversation(req.params.id);
  if (c && c.ownerId !== req.user.id) return res.status(404).json({ error: 'Conversation not found' });
  next();
});
router.use('/jobs/:id', (req, res, next) => {
  const j = service.get(req.params.id);
  if (!j || j.ownerId !== req.user.id) return res.status(404).json({ error: 'Task not found' });
  next();
});

router.get('/conversations/:id', (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(400).json({ error: '会话编号无效' });
  res.json({ conversation: service.conversation(req.params.id), jobs: service.conversationJobs(req.params.id) });
});
router.get('/jobs', (req, res) => {
  if (!['analysis', 'backtest'].includes(req.query.kind)) return res.status(400).json({ error: '任务类型无效' });
  res.json(service.list(req.query.kind, req.user.id));
});
router.get('/jobs/:id', (req, res) => {
  const job = service.get(req.params.id);
  if (!job) return res.status(404).json({ error: '任务不存在' });
  res.json(job);
});
router.get('/jobs/:id/market-data', async (req, res) => {
  try { res.json(await service.marketData(req.params.id)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.get('/jobs/:id/events', (req, res) => {
  if (!service.get(req.params.id)) return res.status(404).json({ error: '任务不存在' });
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  let cursor = Number(req.get('Last-Event-ID') || 0);
  if (!Number.isSafeInteger(cursor) || cursor < 0) cursor = 0;
  const send = () => {
    if (!sessionUser(req)) { clearInterval(timer); res.end(); return; }
    for (const event of service.events(req.params.id, cursor)) {
      res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
      cursor = event.seq;
    }
    if (['completed', 'failed', 'cancelled'].includes(service.get(req.params.id)?.status)) { clearInterval(timer); res.end(); }
  };
  const timer = setInterval(() => { send(); if (!res.writableEnded) res.write(': heartbeat\n\n'); }, 500);
  send();
  req.on('close', () => clearInterval(timer));
});

router.use((req, res, next) => {
  if (!req.is('application/json')) return res.status(415).json({ error: '请使用 JSON 请求' });
  const origin = req.get('Origin');
  if (origin) {
    let host;
    try { host = new URL(origin).hostname; } catch { return res.status(403).json({ error: '来源无效' }); }
    if (host !== req.hostname) return res.status(403).json({ error: '不接受跨站写入' });
  }
  next();
});

router.post('/analysis', (req, res) => {
  const parsed = analysisSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(x => x.message).join('；') });
  try {
    const existing = service.conversation(parsed.data.conversationId);
    if (existing && existing.ownerId !== req.user.id) return res.status(404).json({ error: 'Conversation not found' });
    service.storeInstance().saveConversation(parsed.data.conversationId, parsed.data, req.user.id);
    const job = service.submitAnalysis(req.user.id, parsed.data, '任务已保存，等待计算');
    res.status(202).json(job);
  } catch (error) { fail(res, error); }
});
router.post('/chat', async (req, res) => {
  try {
    const job = await service.chat(req.user.id, req.body);
    res.status(202).json(job);
  } catch (error) { fail(res, error); }
});
router.post('/jobs/:id/cancel', (req, res) => {
  try { res.json(service.cancel(req.params.id)); }
  catch (error) { fail(res, error); }
});

export default router;
