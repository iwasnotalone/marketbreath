import { Catch, Controller, Get, HttpCode, Inject, Module, Post, Req, UseFilters } from '@nestjs/common';
import type { ArgumentsHost, MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { requireAuth, requireAdmin, protectWrite } from '../../platform/auth.mjs';
import { errors } from '../../platform/bootstrap.mjs';
import { BillingService } from './billing.service.ts';
import { BillingRepository } from './billing.repository.ts';

type SignedRequest = Request<Record<string, string>, unknown, unknown> & {user: {id: string}};

class BillingErrors {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    return errors(error, http.getRequest(), http.getResponse(), http.getNext());
  }
}
Catch()(BillingErrors);

class BillingController {
  private readonly service: BillingService;
  constructor(service: BillingService) { this.service = service; }

  summary(req: SignedRequest) { return this.service.summary(req.user.id); }
  overview(req: SignedRequest) { return this.service.overview(req.query); }
  settings(req: SignedRequest) { return this.service.settings(req.user.id, req.body); }
  updateUser(req: SignedRequest) { return this.service.updateUser(req.user.id, req.params.id, req.body); }
  reconcile(req: SignedRequest) { return this.service.reconcile(req.user.id, req.params.id, req.body); }
}
Controller()(BillingController);
Inject(BillingService)(BillingController, undefined, 0);
UseFilters(BillingErrors)(BillingController);

function route(name: keyof BillingController, method: MethodDecorator) {
  const proto = BillingController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  Req()(proto, name, 0);
  HttpCode(200)(proto, name, descriptor);
  method(proto, name, descriptor);
}
route('summary', Get('/api/credits'));
route('overview', Get('/api/admin/billing'));
route('settings', Post('/api/admin/billing/settings'));
route('updateUser', Post('/api/admin/billing/users/:id'));
route('reconcile', Post('/api/admin/billing/review/:id'));

// Nest handles middleware exceptions before controller filters run.
async function authenticate(req: Request, res: Response, next: NextFunction) {
  try { await requireAuth(req, res, next); }
  catch (error) { errors(error, req, res, next); }
}

export class BillingModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(authenticate, protectWrite).forRoutes('/api/credits');
    consumer.apply(authenticate, requireAdmin, protectWrite).forRoutes('/api/admin/billing');
  }
}
Module({controllers: [BillingController], providers: [BillingService, BillingRepository]})(BillingModule);
