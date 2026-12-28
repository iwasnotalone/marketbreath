import { Module } from '@nestjs/common';
import { BacktestModule } from './backtest.controller.ts';
export class BacktestRootModule {}
Module({ imports: [BacktestModule] })(BacktestRootModule);