import { Controller, Get, Inject, Module, Next, Post, Req, Res, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { NextFunction, RequestHandler, Response } from 'express';
import { enabled } from '../../platform/config.mjs';
import { TradingRepository } from './trading.repository.ts';
import { TradingError, TradingService } from './trading.service.ts';

type TradingRequest = { user: { id: string }; params: { id: string }; body: Record<string, unknown> };
async function respond(res: Response, next: NextFunction, result: Promise<unknown>, status = 200) {
  try {
    const value = await result;
    if (!res.destroyed) res.status(status).json(value);
  } catch (error) {
    if (!(error instanceof TradingError)) return next(error);
    if (!res.destroyed) res.status(error.status).json({ error: error.message });
  }
}
export class TradingStrategyController {
  private readonly service: TradingService;
  constructor(service: TradingService) { this.service = service; }
  list(req: TradingRequest, res: Response, next: NextFunction) {
    return respond(res, next, this.service.list(req.user.id));
  }
  create(req: TradingRequest, res: Response, next: NextFunction) {
    return respond(res, next, this.service.create(req.user.id, req.body), 201);
  }
  async draft(req: TradingRequest, res: Response, next: NextFunction) {
    const abort = new AbortController();
    const disconnected = () => { if (!res.writableEnded) abort.abort(); };
    res.on('close', disconnected);
    try { await respond(res, next, this.service.draft(req.user.id, req.body, abort.signal)); }
    finally { res.off('close', disconnected); }
  }
  get(req: TradingRequest, res: Response, next: NextFunction) {
    return respond(res, next, this.service.get(req.user.id, req.params.id));
  }
  remove(req: TradingRequest, res: Response, next: NextFunction) {
    return respond(res, next, this.service.remove(req.user.id, req.params.id));
  }
  update(req: TradingRequest, res: Response, next: NextFunction) {
    return respond(res, next, this.service.update(req.user.id, req.params.id, req.body));
  }
}
Inject(TradingService)(TradingStrategyController, undefined, 0);
Controller('api/strategies')(TradingStrategyController);
const prototype = TradingStrategyController.prototype;
for (const [name, route] of [
  ['list', Get()], ['create', Post()], ['draft', Post('draft')],
  ['get', Get(':id')], ['remove', Post(':id/delete')], ['update', Post(':id')],
] as const) {
  route(prototype, name, Object.getOwnPropertyDescriptor(prototype, name)!);
  Req()(prototype, name, 0);
  Res()(prototype, name, 1);
  Next()(prototype, name, 2);
}
export class TradingStrategyModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const auth = enabled ? await import('../../platform/auth.mjs') : await import('../auth/sqlite-session.repository.ts');
    const authenticate: RequestHandler = async (req, res, next) => {
      try { await auth.requireAuth(req, res, next); }
      catch (error) { next(error); }
    };
    consumer.apply(authenticate, auth.protectWrite).forRoutes(TradingStrategyController);
  }
}
Module({ controllers: [TradingStrategyController], providers: [TradingService, TradingRepository] })(TradingStrategyModule);
