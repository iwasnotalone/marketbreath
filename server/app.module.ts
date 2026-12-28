import { Module } from '@nestjs/common';
import { enabled } from './platform/config.mjs';
import { AuthModule } from './modules/auth/auth.module.ts';
import { BreadthModule } from './modules/breadth/breadth.module.ts';
import { OperationsModule } from './modules/operations/operations.module.ts';
import { ResearchModule } from './modules/research/research.module.ts';
import { StrategyModule } from './modules/strategy/strategy.module.ts';
import { MemoryModule } from './modules/research/memory.module.ts';
import { BacktestRootModule } from './modules/backtest/backtest.module.ts';

export class AppModule {}
Module({ imports: [AuthModule, OperationsModule, StrategyModule, ResearchModule, BreadthModule, BacktestRootModule, ...(enabled ? [MemoryModule] : [])] })(AppModule);
