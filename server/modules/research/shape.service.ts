import type { Request, Response } from 'express';
import { shapeRequestSchema, shapeFailure, validateShapeResult } from './study.types.ts';
import type { Clock, Limiter, ShapeRequest } from './study.types.ts';
import { StudyRunner } from './study.runner.ts';

export function localLimit(now: Clock = Date.now): Limiter {
  const accounts = new Map<string, { count: number; until: number }>();
  return (key, limit, seconds) => {
    const time = now();
    for (const [id, entry] of accounts) if (entry.until <= time) accounts.delete(id);
    const entry = accounts.get(key) ?? { count: 0, until: time + seconds * 1000 };
    accounts.set(key, entry);
    return ++entry.count <= limit;
  };
}

type SignedRequest = Request & { user: { id: string } };
type CacheEntry = { result: unknown; until: number };

// 形态扫描：合并完全相同的在途请求，缓存成功结果 30 秒，最多 2 个并发扫描。
// 执行函数经 StudyRunner 注入以便测试替换。
export class ShapeService {
  private readonly rateLimit: Limiter;
  private readonly runner: StudyRunner;
  private readonly now: Clock;
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly cache = new Map<string, CacheEntry>();

  constructor(runner: StudyRunner, now: Clock = Date.now, rateLimit: Limiter = localLimit(now)) {
    this.runner = runner;
    this.now = now;
    this.rateLimit = rateLimit;
  }

  private async scan(input: ShapeRequest, key: string): Promise<unknown> {
    const output = await this.runner.shape(input);
    const error = shapeFailure.safeParse(output);
    if (error.success) return error.data;
    const result = validateShapeResult(output, input);
    if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, { result, until: this.now() + 30_000 });
    return result;
  }

  async handle(req: SignedRequest, res: Response): Promise<Response> {
    const parsed = shapeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: '请检查六位股票代码、交易日数、匹配方式、阶段和筛选条件' });
    }
    try {
      if (!await this.rateLimit('shape-pool:' + req.user.id, 6, 60)) {
        return res.set('Retry-After', '60').status(429).json({ error: '提交过于频繁，请稍后重试' });
      }
      const key = JSON.stringify(parsed.data);
      const cached = this.cache.get(key);
      if (cached && cached.until > this.now()) return res.json(cached.result);
      this.cache.delete(key);
      if (!this.pending.has(key)) {
        if (this.pending.size >= 2) return res.status(503).json({ error: '选股服务繁忙，请稍后重试' });
        this.pending.set(key, this.scan(parsed.data, key).finally(() => this.pending.delete(key)));
      }
      const result = await this.pending.get(key);
      const failure = (result as { error?: string } | null)?.error;
      return res.status(failure ? 422 : 200).json(result);
    } catch (error) {
      return res.status(503).json({ error: (error as { killed?: boolean } | null)?.killed ? '选股计算超时，请稍后重试' : '选股服务暂不可用，请稍后重试' });
    }
  }
}
