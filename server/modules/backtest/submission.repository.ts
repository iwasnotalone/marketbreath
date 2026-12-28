import { enabled } from '../../platform/config.mjs';

export type BacktestTask = { id: string; ownerId?: string; kind: 'backtest'; status: string; input: Record<string, unknown>; [key: string]: unknown };
export interface SubmissionRepository {
  submit(owner: string, input: Record<string, unknown>, key?: string, traceId?: string): Promise<BacktestTask>;
}

export async function createSubmissionRepository(): Promise<SubmissionRepository> {
  if (enabled) {
    const { store, jobView } = await import('../../platform/store.mjs');
    return { submit: async (owner, input, key, trace) => jobView(await store.submit(owner, 'backtest', input, key, trace)) as BacktestTask };
  }
  const { getResearchService } = await import('../research/research.service.ts');
  return { submit: async (owner, input) => getResearchService().submitBacktest(owner, input) as unknown as BacktestTask };
}