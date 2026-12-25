import { Module } from '@nestjs/common';
import type { Express } from 'express';
import type { Runtime } from '../../infrastructure/runtime.ts';

export class AuthModule {
  mount(app: Express, { auth }: Runtime) {
    app.use(auth.auditUsage);
    app.use('/api/auth', auth.default);
  }
}
Module({})(AuthModule);