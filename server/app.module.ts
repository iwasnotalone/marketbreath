import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module.ts';
import { BreadthModule } from './modules/breadth/breadth.module.ts';
import { OperationsModule } from './modules/operations/operations.module.ts';
import { ResearchModule } from './modules/research/research.module.ts';
import { StrategyModule } from './modules/strategy/strategy.module.ts';

export class AppModule {}
Module({ imports: [AuthModule, OperationsModule, StrategyModule, ResearchModule, BreadthModule] })(AppModule);
