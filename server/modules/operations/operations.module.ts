import { Module, type ModuleMetadata } from '@nestjs/common';
import { enabled } from '../../platform/config.mjs';
import { AdminModule } from '../admin/admin.controller.ts';
import { DailyPicksModule } from '../daily-picks/daily-picks.controller.ts';

// Operations controllers share one permission contract and register per backend:
// admin runs on both stacks, billing and feedback persist only in PostgreSQL.
const auth = enabled ? await import('../../platform/auth.mjs') : await import('../auth/sqlite-session.repository.ts');
const {requireAdmin} = await import('../auth/guards.ts');
const imports: NonNullable<ModuleMetadata['imports']> = [AdminModule, DailyPicksModule.register({...auth, requireAdmin})];
if (enabled) {
  const [{ BillingModule }, { FeedbackModule }] = await Promise.all([
    import('../billing/billing.controller.ts'),
    import('../feedback/feedback.controller.ts'),
  ]);
  imports.push(BillingModule, FeedbackModule);
}

export class OperationsModule {}
Module({ imports })(OperationsModule);
