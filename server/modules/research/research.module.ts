import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule, Type } from '@nestjs/common';
import type { NextFunction, Request, Response, ErrorRequestHandler } from 'express';
import { KnowledgeModule } from '../knowledge/knowledge.module.ts';
import { LabModule } from '../lab/lab.module.ts';
import { enabled } from '../../platform/config.mjs';
import { StudyController } from './study.controller.ts';
import { StudyService, localLimit as reverseLimit } from './study.service.ts';
import { ShapeService, localLimit as shapeLimit } from './shape.service.ts';
import { StudyRunner } from './study.runner.ts';

export const bodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: '请求内容不是有效的 JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: '请求内容过大' });
  if (err.status === 415) return res.status(415).json({ error: '不支持的请求编码' });
  next(err);
};

const secured: Type[] = [StudyController];
const publicControllers: Type[] = [];
const providers: Type[] = [];
if (enabled) {
  const { PgResearchController } = await import('./pg.controller.ts');
  const { ReadyController } = await import('./ready.controller.ts');
  const { PgResearchRepository } = await import('./pg.repository.mjs');
  const { PgResearchService } = await import('./pg.service.mjs');
  secured.push(PgResearchController);
  publicControllers.push(ReadyController);
  providers.push(PgResearchRepository, PgResearchService);
} else {
  const { ResearchController } = await import('./research.controller.ts');
  secured.push(ResearchController);
}

export class ResearchModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const { requireAuth, protectWrite } = enabled ? await import('../../platform/auth.mjs') : await import('../auth/sqlite-session.repository.ts');
    const errors = enabled ? (await import('../../platform/bootstrap.mjs')).errors : null;
    async function authenticate(req: Request, res: Response, next: NextFunction) {
      try { await requireAuth(req, res, next); }
      catch (error) { if (errors) errors(error, req, res, next); else next(error); }
    }
    // 写保护先于登录，保持跨站请求返回 403 而非 401。
    consumer.apply(protectWrite, authenticate).forRoutes(...secured);
  }
}

Module({
  imports: [KnowledgeModule, LabModule],
  controllers: [...secured, ...publicControllers],
  providers: [
    ...providers,
    StudyRunner,
    { provide: StudyService, useFactory: async (runner: StudyRunner) => {
        const rateLimit = enabled ? (await import('../../platform/redis.mjs')).rateLimit : reverseLimit();
        return new StudyService(runner, rateLimit);
      }, inject: [StudyRunner] },
    { provide: ShapeService, useFactory: async (runner: StudyRunner) => {
        const rateLimit = enabled ? (await import('../../platform/redis.mjs')).rateLimit : shapeLimit();
        return new ShapeService(runner, Date.now, rateLimit);
      }, inject: [StudyRunner] },
  ],
})(ResearchModule);
