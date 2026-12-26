import { z } from 'zod';

// 每次请求命中一个账户级限流桶；platform 模式由 Redis 提供，SQLite 模式用内存闭包。
export type Limiter = (key: string, limit: number, seconds: number) => boolean | Promise<boolean>;
export type Clock = () => number;

// 反向研究：由 N 组 (symbol, date) 观察样本回放后续涨跌。输入、输出与 worker 契约。
export const observation = z.strictObject({
  symbol: z.string().regex(/^\d{6}$/),
  date: z.iso.date(),
});
export type Observation = z.infer<typeof observation>;

export const reverseRequestSchema = z.strictObject({
  cases: z.array(observation).min(1).max(12),
  horizon: z.literal([5, 10, 20]),
  threshold: z.number().min(0).max(50),
});
export type ReverseRequest = z.infer<typeof reverseRequestSchema>;

export const sample = observation.extend({
  name: z.string(), source: z.string(), endDate: z.iso.date(), returnPct: z.number(),
  hit: z.boolean(), features: z.array(z.number()),
});
export type Sample = z.infer<typeof sample>;

export const reverseResponseSchema = z.object({
  samples: z.array(sample), controls: z.array(sample), warnings: z.array(z.string()),
  features: z.array(z.object({
    label: z.string(), unit: z.enum(['%', '倍']), mean: z.number(), min: z.number(), max: z.number(),
    hitMean: z.number().nullable(), missMean: z.number().nullable(),
  })).min(1),
});
export type ReverseResponse = z.infer<typeof reverseResponseSchema>;

// 形态扫描：按参照股票窗口筛选相似形态候选。
const shapeSymbol = z.string().regex(/^(?:00|30|60|68)\d{4}$/);
export const shapeRequestSchema = z.strictObject({
  symbol: shapeSymbol, days: z.int().min(30).max(180), mode: z.enum(['logic', 'path']),
  stage: z.enum(['any', 'same', 'lower', 'middle', 'upper']), minTouches: z.int().min(1).max(6),
  maxDrift: z.int().min(1).max(50), edge: z.int().min(5).max(30), limit: z.int().min(1).max(50),
});
export type ShapeRequest = z.infer<typeof shapeRequestSchema>;

const shapeCount = z.int().nonnegative();
const shapePrice = z.number().positive();
const shapePercent = z.number().min(0).max(100);
const shapeItem = z.strictObject({
  symbol: shapeSymbol, name: z.string().trim().min(1), close: shapePrice, low: shapePrice, high: shapePrice,
  position: shapePercent, stage: z.enum(['lower', 'middle', 'upper']), lowerTouches: shapeCount, upperTouches: shapeCount,
  drift: z.number(), score: shapePercent, passes: z.boolean(), series: z.array(shapePrice).min(30).max(180),
});
export type ShapeItem = z.infer<typeof shapeItem>;

export const shapeFailure = z.strictObject({ error: z.string().trim().min(1).max(512) });
export const shapeResponseSchema = z.strictObject({
  start: z.iso.date(), asOf: z.iso.date(), dates: z.array(z.iso.date()).min(30).max(180),
  requestedDays: z.int().min(30).max(180), days: z.int().min(30).max(180),
  universe: shapeCount, covered: shapeCount, matched: shapeCount, excluded: z.record(z.string().min(1), shapeCount),
  reference: shapeItem, results: z.array(shapeItem).max(50), warnings: z.array(z.string()),
});
export type ShapeResponse = z.infer<typeof shapeResponseSchema>;
export type ShapeFailure = z.infer<typeof shapeFailure>;

export function validateShapeResult(output: unknown, input: ShapeRequest): ShapeResponse {
  const result = shapeResponseSchema.parse(output);
  const { dates, reference, results, universe, covered, matched, days } = result;
  // 原型停牌时窗口会被缩短；缩短后的天数必须自洽，且只能小于请求值。
  if (days !== dates.length || result.requestedDays !== input.days || days > input.days
      || (days !== input.days && !result.warnings.some(w => w.includes('缩短')))
      || dates[0] !== result.start || dates.at(-1) !== result.asOf
      || dates.some((date, i) => i > 0 && date <= dates[i - 1]) || reference.symbol !== input.symbol
      || !covered || covered + Object.values(result.excluded).reduce((sum, n) => sum + n, 0) !== universe
      || matched >= covered || results.length !== Math.min(input.limit, matched)
      || results.some((stock, i) => i > 0 && stock.score > results[i - 1].score)) {
    throw new Error('扫描窗口或计数不匹配');
  }
  const stage = input.stage === 'same' ? reference.stage : input.stage;
  const seen = new Set<string>();
  for (const stock of [reference, ...results]) {
    const { series, symbol } = stock;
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
