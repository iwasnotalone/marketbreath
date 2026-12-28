import { z } from 'zod';
import { getStrategy } from '../strategy/trading.repository.ts';

export async function resolveTradingSnapshot(body: Record<string, unknown>, owner: string) {
  if (!body?.strategyId) return body;
  const parsed = z.string().uuid().safeParse(body.strategyId);
  if (!parsed.success) throw Object.assign(new Error('策略编号无效'), { status: 400 });
  const strategy = await getStrategy(parsed.data, owner);
  if (!strategy) throw Object.assign(new Error('策略不存在'), { status: 404 });
  const { id, title, symbol } = strategy;
  const entryMode = body.entryMode ?? strategy.entryMode ?? 'fixed';
  return {
    ...body, strategyId: id, strategyTitle: title, strategyType: 'winrate', symbol,
    buyPrice: entryMode !== 'fixed' ? null : (body.buyPrice ?? strategy.buyPrice),
    sellPrice: entryMode === 'kdj' ? null : (body.sellPrice ?? strategy.sellPrice),
    stopLoss: body.stopLoss ?? strategy.stopLoss, entryMode,
    jBuy: body.jBuy ?? strategy.jBuy ?? 0, jSell: body.jSell ?? strategy.jSell ?? 100,
    maPeriod: entryMode === 'ma' ? (body.maPeriod ?? strategy.maPeriod) : undefined,
  };
}
