import { z } from 'zod';
import { backtestSchema } from '../../platform/schemas.mjs';
import { resolveAiSnapshot } from './ai-snapshot.ts';
import { resolveTradingSnapshot } from './trading-snapshot.ts';
import { createSubmissionRepository, type BacktestTask, type SubmissionRepository } from './submission.repository.ts';

export class SubmissionError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export class BacktestSubmissionService {
  private repository?: SubmissionRepository;
  private async repo() { return this.repository ??= await createSubmissionRepository(); }
  async submit(owner: string, body: unknown, key?: string, traceId?: string): Promise<BacktestTask> {
    try {
      const parsed = backtestSchema.parse(body) as Record<string, unknown>;
      // Resolve in this order: each snapshot is copied, so later resolution cannot
      // mutate the strategy version that was loaded for the request.
      const ai = await resolveAiSnapshot({ ...parsed }, owner);
      const snapshot = await resolveTradingSnapshot({ ...(ai as Record<string, unknown>) }, owner);
      return await (await this.repo()).submit(owner, snapshot as Record<string, unknown>, key, traceId);
    } catch (error) {
      if (error instanceof SubmissionError) throw error;
      const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : error instanceof z.ZodError ? 400 : 500;
      const message = error instanceof z.ZodError ? error.issues.map(x => x.message).join('；') : error instanceof Error ? error.message : String(error);
      throw new SubmissionError(status, message);
    }
  }
}