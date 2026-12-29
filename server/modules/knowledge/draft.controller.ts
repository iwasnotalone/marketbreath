import { Body, Controller, Inject, Module, Next, Post, Req, Res, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { NextFunction, RequestHandler, Response } from 'express';
import { enabled } from '../../platform/config.mjs';
import { DraftRepository } from './draft.repository.ts';
import { KnowledgeDraftService } from './draft.service.ts';

export class KnowledgeDraftController {
  private readonly service: KnowledgeDraftService;
  constructor(service: KnowledgeDraftService) { this.service = service; }

  async create(req: { user: { id: string } }, body: unknown, res: Response, next: NextFunction) {
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      const draft = await this.service.create(req.user.id, body, controller.signal);
      if (res.destroyed) return;
      if ('error' in draft) res.status(draft.status).json({ error: draft.error });
      else res.status(200).json(draft);
    } catch (error) { next(error); }
    finally { res.off('close', close); }
  }
}
Inject(KnowledgeDraftService)(KnowledgeDraftController, undefined, 0);
Controller('api/knowledge/draft')(KnowledgeDraftController);
const prototype = KnowledgeDraftController.prototype;
Post()(prototype, 'create', Object.getOwnPropertyDescriptor(prototype, 'create')!);
Req()(prototype, 'create', 0);
Body()(prototype, 'create', 1);
Res()(prototype, 'create', 2);
Next()(prototype, 'create', 3);

export class KnowledgeDraftModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const auth = enabled ? await import('../../platform/auth.mjs') : await import('../auth/sqlite-session.repository.ts');
    const authenticate: RequestHandler = async (req, res, next) => {
      try { await auth.requireAuth(req, res, next); }
      catch (error) { next(error); }
    };
    consumer.apply(authenticate, auth.protectWrite).forRoutes('api/knowledge/draft');
  }
}
Module({ controllers: [KnowledgeDraftController], providers: [KnowledgeDraftService, DraftRepository] })(KnowledgeDraftModule);
