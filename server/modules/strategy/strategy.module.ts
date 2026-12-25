import { Module } from '@nestjs/common';
import type { Express } from 'express';

export class StrategyModule {
  async mount(app: Express) {
    const strategies = await import('../../strategies.mjs');
    const ai = await import('../../ai-strategies.mjs');
    app.use('/api/strategies', strategies.default);
    app.use('/api/ai-strategies', ai.default);
    app.use('/api/knowledge/draft', (await import('../../knowledge-drafts.mjs')).default);
    app.post('/api/research/backtests', ...ai.aiBacktest, ...strategies.strategyBacktest);
  }
}
Module({})(StrategyModule);