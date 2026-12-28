import { Module } from '@nestjs/common';

import { KnowledgeDraftModule } from '../knowledge/draft.controller.ts';
import { AiStrategyModule } from './ai.controller.ts';
import { TradingStrategyModule } from './trading.controller.ts';

export class StrategyModule {}
Module({ imports: [KnowledgeDraftModule, AiStrategyModule, TradingStrategyModule] })(StrategyModule);
