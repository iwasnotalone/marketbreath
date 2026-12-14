import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { runStudy } from './reverse-study.mjs';

const script = fileURLToPath(new URL('../scripts/shape_pool.py', import.meta.url));
const symbol = z.string().regex(/^(?:00|30|60|68)\d{4}$/);
const requestSchema = z.strictObject({
  symbol, days:z.int().min(30).max(180), mode:z.enum(['logic','path']),
  stage:z.enum(['any','same','lower','middle','upper']), minTouches:z.int().min(1).max(6),
  maxDrift:z.int().min(1).max(50), edge:z.int().min(5).max(30), limit:z.int().min(1).max(50),
});

const count = z.int().nonnegative();
const price = z.number().positive();
const percent = z.number().min(0).max(100);
const item = z.strictObject({
  symbol, name:z.string().trim().min(1), close:price, low:price, high:price,
  position:percent, stage:z.enum(['lower','middle','upper']), lowerTouches:count, upperTouches:count,
  drift:z.number(), score:percent, passes:z.boolean(), series:z.array(price).min(30).max(180),
});
const failure = z.strictObject({error:z.string().trim().min(1).max(512)});
const responseSchema = z.strictObject({
  start:z.iso.date(), asOf:z.iso.date(), dates:z.array(z.iso.date()).min(30).max(180),
  requestedDays:z.int().min(30).max(180), days:z.int().min(30).max(180),
  universe:count, covered:count, matched:count, excluded:z.record(z.string().min(1),count),
  reference:item, results:z.array(item).max(50), warnings:z.array(z.string()),
});

function validateResult(output, input) {
  const result = responseSchema.parse(output);
  const {dates, reference, results, universe, covered, matched, days} = result;
  // 原型停牌时窗口会被缩短；缩短后的天数必须自洽，且只能小于请求值。
  if (days !== dates.length || result.requestedDays !== input.days || days > input.days
      || (days !== input.days && !result.warnings.some(w => w.includes('缩短')))
      || dates[0] !== result.start || dates.at(-1) !== result.asOf
      || dates.some((date,i) => i > 0 && date <= dates[i-1]) || reference.symbol !== input.symbol
      || !covered || covered + Object.values(result.excluded).reduce((sum,n) => sum + n,0) !== universe
      || matched >= covered || results.length !== Math.min(input.limit, matched)
      || results.some((stock,i) => i > 0 && stock.score > results[i-1].score)) {
    throw new Error('扫描窗口或计数不匹配');
  }
  const stage = input.stage === 'same' ? reference.stage : input.stage;
  const seen = new Set();
  for (const stock of [reference,...results]) {
    const {series, symbol} = stock;
    const ratio = (stock.close - stock.low) / (stock.high - stock.low);
    const edge = input.edge / 100;
    const actualStage = ratio <= edge ? 'lower' : ratio >= 1 - edge ? 'upper' : 'middle';
    const passes = Math.min(stock.lowerTouches, stock.upperTouches) >= input.minTouches && Math.abs(stock.drift) <= input.maxDrift;
    if (seen.has(symbol) || series.length !== days || stock.close !== series.at(-1)
        || stock.low !== Math.min(...series) || stock.high !== Math.max(...series)
        || stock.high <= stock.low || Math.abs(ratio * 100 - stock.position) > 1e-6 || stock.stage !== actualStage
        || stock.passes !== passes || (stock !== reference && input.mode === 'logic' && !passes)
        || stock.lowerTouches > days || stock.upperTouches > days
        || (stock !== reference && stage !== 'any' && stock.stage !== stage)) {
      throw new Error('候选股票与窗口或条件不匹配');
    }
    seen.add(symbol);
  }
  return result;
}

export function runShapePool(body, {args=[script], timeout=90_000} = {}) {
  return runStudy(body, {args, timeout});
}

function localLimit(now) {
  const accounts = new Map();
  return (key, limit, seconds) => {
    const time = now();
    for (const [id, entry] of accounts) if (entry.until <= time) accounts.delete(id);
    const entry = accounts.get(key) ?? {count:0, until:time + seconds * 1000};
    accounts.set(key, entry);
    return ++entry.count <= limit;
  };
}

export function createShapePool({run=runShapePool, now=Date.now, rateLimit=localLimit(now)} = {}) {
  // Only public market data is shared; authentication and account limits precede every lookup.
  const pending = new Map();
  const cache = new Map();
  async function scan(input, key) {
    const output = await run(input);
    const error = failure.safeParse(output);
    if (error.success) return error.data;
    const result = validateResult(output, input);
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    cache.set(key, {result, until:now() + 30_000});
    return result;
  }

  return async (req,res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({error:'请检查六位股票代码、交易日数、匹配方式、阶段和筛选条件'});
    try {
      if (!await rateLimit('shape-pool:' + req.user.id, 6, 60)) {
        return res.set('Retry-After','60').status(429).json({error:'提交过于频繁，请稍后重试'});
      }
      const key = JSON.stringify(parsed.data);
      const cached = cache.get(key);
      if (cached && cached.until > now()) return res.json(cached.result);
      cache.delete(key);
      if (!pending.has(key)) {
        if (pending.size >= 2) return res.status(503).json({error:'选股服务繁忙，请稍后重试'});
        pending.set(key, scan(parsed.data, key).finally(() => pending.delete(key)));
      }
      const result = await pending.get(key);
      return res.status(result.error ? 422 : 200).json(result);
    } catch (error) {
      return res.status(503).json({error:error?.killed ? '选股计算超时，请稍后重试' : '选股服务暂不可用，请稍后重试'});
    }
  };
}
