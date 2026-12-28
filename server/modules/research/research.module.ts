import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { ErrorRequestHandler, Express, RequestHandler } from 'express';
import { KnowledgeModule } from '../knowledge/knowledge.module.ts';
import { enabled } from '../../platform/config.mjs';
import type { Runtime } from '../../infrastructure/runtime.ts';
import { StudyController } from './study.controller.ts';
import { StudyService, localLimit as reverseLimit } from './study.service.ts';
import { ShapeService, localLimit as shapeLimit } from './shape.service.ts';
import { StudyRunner } from './study.runner.ts';

type Limiter = (key: string, limit: number, seconds: number) => boolean | Promise<boolean>;
type LabFactory = (options: {
  auth: Pick<Runtime['auth'], 'protectWrite' | 'requireAuth'>;
  limit?: Limiter;
}) => RequestHandler;

const bodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({error:'请求内容不是有效的 JSON'});
  if (err.type === 'entity.too.large') return res.status(413).json({error:'请求内容过大'});
  if (err.status === 415) return res.status(415).json({error:'不支持的请求编码'});
  next(err);
};

export class ResearchModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const { requireAuth, protectWrite } = enabled ? await import('../../platform/auth.mjs') : await import('../../auth.mjs');
    const errors = enabled ? (await import('../../platform/bootstrap.mjs')).errors : null;
    async function authenticate(req: Request, res: Response, next: NextFunction) {
      try { await requireAuth(req, res, next); }
      catch (error) { if (errors) errors(error, req, res, next); else next(error); }
    }
    // 写保护先于登录，保持跨站请求返回 403 而非 401。
    consumer.apply(protectWrite, authenticate).forRoutes(StudyController);
  }

  async mount(app: Express, { auth, research, platform }: Runtime) {
    const { protectWrite, requireAuth } = auth;
    app.use(['/api/research/reverse-study', '/api/research/shape-pool'], bodyErrors);
    const { createLab } = await import('../../lab.mjs');
    const rateLimit = platform ? (await import('../../platform/redis.mjs')).rateLimit : undefined;
    app.use('/api/research/lab', (createLab as LabFactory)({auth: {requireAuth, protectWrite}, limit: rateLimit}));
    // 反向/形态已由 StudyController 原生接管，回测提交由 BacktestController 原生接管，跳过旧研究前缀路由。
    app.use('/api/research', (req, res, next) => {
      if (req.path === '/reverse-study' || req.path === '/shape-pool') return next();
      if (req.path === '/backtests' && req.method === 'POST') return next();
      return protectWrite(req, res, () => research(req, res, next));
    });
    if (platform) app.get('/api/ready', platform.readiness);
  }
}
Module({
  imports: [KnowledgeModule],
  controllers: [StudyController],
  providers: [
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
