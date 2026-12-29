import 'reflect-metadata';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {modelConfig} from '../research/chat-models.ts';
import {runStrategyDraft} from '../../agent/graphs/strategy.ts';

type StrategyGraph = typeof runStrategyDraft;
type DraftRequest = Parameters<StrategyGraph>[0] & {
  body: {modelProvider: 'deepseek' | 'chatgpt'};
  signal: AbortSignal;
};

export class DraftService {
  private readonly run: StrategyGraph;

  constructor(run: StrategyGraph) {
    this.run = run;
  }

  async execute(request: DraftRequest) {
    request.signal.throwIfAborted();
    const {draft, trace} = await this.run(request);
    if ('guidance' in draft) return draft;
    return {...draft, model: modelConfig(request.body.modelProvider).model, workflow: trace};
  }
}

const strategyGraph = Symbol('strategyGraph');
class DraftModule {}
Module({
  providers: [
    {provide: strategyGraph, useValue: runStrategyDraft},
    {
      provide: DraftService,
      inject: [strategyGraph],
      useFactory: (run: StrategyGraph) => new DraftService(run),
    },
  ],
})(DraftModule);

let service: Promise<DraftService> | undefined;
export function getDraftService(): Promise<DraftService> {
  return service ??= NestFactory.createApplicationContext(DraftModule, {
    abortOnError: false,
    logger: false,
  }).then(context => context.get(DraftService)).catch(error => {
    service = undefined;
    throw error;
  });
}
