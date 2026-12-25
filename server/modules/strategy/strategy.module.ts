import { Module } from '@nestjs/common';
import type { Express } from 'express';
import { KnowledgeDraftModule } from '../knowledge/draft.controller.ts';

export class StrategyModule {
  async mount(app: Express) {
    const strategies = await import('../../strategies.mjs');
    const ai = await import('../../ai-strategies.mjs');
    app.use('/api/strategies', strategies.default);
    app.use('/api/ai-strategies', ai.default);

    app.post('/api/research/backtests', ...ai.aiBacktest, ...strategies.strategyBacktest);
  }
}
Module({ imports: [KnowledgeDraftModule] })(StrategyModule);