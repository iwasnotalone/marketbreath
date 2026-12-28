import type { Request, Response } from 'express';
import { reverseRequestSchema, reverseResponseSchema } from './study.types.ts';
import type { Limiter, ReverseRequest } from './study.types.ts';
import { StudyRunner } from './study.runner.ts';

export function localLimit(): Limiter {
  const accounts = new Map<string, { count: number; until: number }>();
  return (key, limit, seconds) => {
    const now = Date.now();
    for (const [id, entry] of accounts) if (entry.until <= now) accounts.delete(id);
    const entry = accounts.get(key) ?? { count: 0, until: now + seconds * 1000 };
    accounts.set(key, entry);
    return ++entry.count <= limit;
  };
}

type SignedRequest = Request & { user: { id: string } };

// 反向研究：1–12 组观察样本并发回放，账户级限流，最多 2 个并发 worker。
// 业务失败 422，超时/服务故障 503，从不返回部分成功。执行函数经 StudyRunner 注入以便测试替换。
export class StudyService {
  private readonly rateLimit: Limiter;
  private readonly runner: StudyRunner;
  private active = 0;

  constructor(runner: StudyRunner, rateLimit: Limiter = localLimit()) {
    this.runner = runner;
    this.rateLimit = rateLimit;
  }

  async handle(req: SignedRequest, res: Response): Promise<Response> {
    const parsed = reverseRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: '请提供 1–12 组六位股票代码和有效日期（YYYY-MM-DD），周期为 5、10 或 20，阈值为 0–50。' });
    }
    try {
      if (!await this.rateLimit('reverse-study:' + req.user.id, 6, 60)) {
        return res.set('Retry-After', '60').status(429).json({ error: '提交过于频繁，请稍后重试' });
      }
      if (this.active >= 2) return res.status(503).json({ error: '研究服务繁忙，请稍后重试' });
      this.active++;
      let output: unknown;
      try { output = await this.runner.reverse(parsed.data as ReverseRequest); } finally { this.active--; }
      const failure = (output as { error?: unknown } | null)?.error;
      if (typeof failure === 'string' && failure.trim()) return res.status(422).json({ error: failure });
      const result = reverseResponseSchema.parse(output);
      const { cases } = parsed.data;
      if (result.samples.length !== cases.length || result.samples.some((s, i) => s.symbol !== cases[i].symbol || s.date !== cases[i].date)
          || [...result.samples, ...result.controls].some(s => s.features.length !== result.features.length)) {
        throw new Error('研究结果与输入不匹配');
      }
      return res.json(result);
    } catch (error) {
      return res.status(503).json({ error: (error as { killed?: boolean } | null)?.killed ? '研究计算超时，请减少案例后重试' : '研究服务暂不可用，请稍后重试' });
    }
  }
}
