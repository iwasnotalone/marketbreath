import { Body, Catch, Controller, Inject, Module, Post, Req, UseFilters } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter, MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { RequestHandler } from 'express';
import { requireAuth, protectWrite } from '../../platform/auth.mjs';
import { errors } from '../../platform/bootstrap.mjs';
import { FeedbackRepository } from './feedback.repository.ts';
import { FeedbackService } from './feedback.service.ts';

class FeedbackErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    errors(error, http.getRequest(), http.getResponse(), http.getNext());
  }
}
Catch()(FeedbackErrors);

export class FeedbackController {
  private readonly service: FeedbackService;
  constructor(service: FeedbackService) { this.service = service; }

  submit(request: { user: { id: string } }, body: unknown) {
    return this.service.submit(request.user.id, body);
  }
}
Inject(FeedbackService)(FeedbackController, undefined, 0);
Controller('api/feedback')(FeedbackController);
UseFilters(FeedbackErrors)(FeedbackController);
const prototype = FeedbackController.prototype;
Post()(prototype, 'submit', Object.getOwnPropertyDescriptor(prototype, 'submit')!);
Req()(prototype, 'submit', 0);
Body()(prototype, 'submit', 1);

// Session lookup can fail before the controller's exception filter runs.
const authenticate: RequestHandler = async (req, res, next) => {
  try { await requireAuth(req, res, next); }
  catch (error) { errors(error, req, res, next); }
};

export class FeedbackModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(authenticate, protectWrite).forRoutes('api/feedback');
  }
}
Module({ controllers: [FeedbackController], providers: [FeedbackService, FeedbackRepository] })(FeedbackModule);
