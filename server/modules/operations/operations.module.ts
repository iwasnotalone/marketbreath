import { Module } from '@nestjs/common';
import type { Express } from 'express';
import type { Runtime } from '../../infrastructure/runtime.ts';
import { createDailyPicks } from '../../daily-picks.mjs';

export class OperationsModule {
  async mount(app: Express, { auth, admin, platform }: Runtime) {
    const daily = createDailyPicks(auth);
    app.use('/api/daily-picks', daily.router);
    app.use('/api/admin', admin);
    if (platform) {
      app.use('/api/feedback', (await import('../../platform/feedback.mjs')).default);
      const billing = await import('../../platform/billing-routes.mjs');
      app.use('/api/credits', billing.billingRouter);
      app.use('/api/admin/billing', billing.billingAdminRouter);
    }
    return daily;
  }
}
Module({})(OperationsModule);