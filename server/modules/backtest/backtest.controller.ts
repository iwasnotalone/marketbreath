import { Controller, Module, Post, Req, Res, Next, Inject, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { NextFunction, RequestHandler, Response } from 'express';
import { enabled } from '../../platform/config.mjs';
import { BacktestSubmissionService, SubmissionError } from './submission.service.ts';

type Request = { user: { id: string }; body: unknown; get(name: string): string | undefined; traceId?: string };
export class BacktestController {
  private readonly service: BacktestSubmissionService;
  constructor(service: BacktestSubmissionService) { this.service = service; }
  async submit(req: Request, res: Response, next: NextFunction) {
    try {
      const task = await this.service.submit(req.user.id, req.body, req.get('Idempotency-Key'), req.traceId);
      return res.status(202).json(task);
    } catch (error) {
      if (error instanceof SubmissionError) return res.status(error.status).json({ error: error.message });
      return next(error);
    }
  }
}
Inject(BacktestSubmissionService)(BacktestController, undefined, 0);
Controller('api/research')(BacktestController);
Post('backtests')(BacktestController.prototype, 'submit', Object.getOwnPropertyDescriptor(BacktestController.prototype, 'submit')!);
Req()(BacktestController.prototype, 'submit', 0); Res()(BacktestController.prototype, 'submit', 1); Next()(BacktestController.prototype, 'submit', 2);

export class BacktestModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const auth = enabled ? await import('../../platform/auth.mjs') : await import('../auth/sqlite-session.repository.ts');
    const authenticate: RequestHandler = async (req, res, next) => { try { await auth.requireAuth(req, res, next); } catch (error) { next(error); } };
    consumer.apply(authenticate, auth.protectWrite).forRoutes(BacktestController);
  }
}
Module({ controllers: [BacktestController], providers: [BacktestSubmissionService] })(BacktestModule);