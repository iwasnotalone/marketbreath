import { Module, RequestMethod } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule, Type } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { KnowledgeModule } from '../knowledge/knowledge.module.ts';
import { enabled } from '../../platform/config.mjs';
import { StudyController } from './study.controller.ts';
import { StudyService, localLimit as reverseLimit } from './study.service.ts';
import { ShapeService, localLimit as shapeLimit } from './shape.service.ts';
import { StudyRunner } from './study.runner.ts';

type Limiter = (key: string, limit: number, seconds: number) => boolean | Promise<boolean>;
type LabFactory = (options: { auth: { protectWrite: RequestHandler; requireAuth: RequestHandler }; limit?: Limiter }) => RequestHandler;

// 反向/形态接口的请求体解析错误统一转 400/413/415，避免底层解析异常直接冒泡。
export const bodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: '请求内容不是有效的 JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: '请求内容过大' });
  if (err.status === 415) return res.status(415).json({ error: '不支持的请求编码' });
  next(err);
};

// SQLite 研究路由仅在旧版模式下注册；平台模式由 platform/researchRouter 中间件接管。
const controllers: Type<any>[] = [StudyController];
if (!enabled) {
  const { ResearchController } = await import('./research.controller.ts');
  controllers.push(ResearchController);
}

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
    if (!enabled) {
      const { ResearchController } = await import('./research.controller.ts');
      consumer.apply(protectWrite, authenticate).forRoutes(ResearchController);
    }
    // AI 量化实验室：createLab 返回 express Router，作为中间件挂载到 /api/research/lab。
    const { createLab } = await import('../../lab.mjs');
    const rateLimit = enabled ? (await import('../../platform/redis.mjs')).rateLimit : undefined;
    const lab = (createLab as LabFactory)({ auth: { requireAuth, protectWrite }, limit: rateLimit });
    consumer.apply(lab).forRoutes('api/research/lab');
    // 平台研究路由（PostgreSQL）：写保护先于登录（与 StudyController 一致），
    // 并排除已由 Study/Backtest 控制器接管的路径。
    if (enabled) {
      const { researchRouter, readiness } = await import('../../platform/bootstrap.mjs');
      const guardedResearch: RequestHandler = (req, res, next) =>
        protectWrite(req, res, () => researchRouter(req, res, next));
      consumer.apply(guardedResearch)
        .exclude(
          { path: 'api/research/reverse-study', method: RequestMethod.ALL },
          { path: 'api/research/shape-pool', method: RequestMethod.ALL },
          { path: 'api/research/backtests', method: RequestMethod.POST },
        )
        .forRoutes('api/research');
      consumer.apply((req: Request, res: Response) => { void readiness(req, res); })
        .forRoutes({ path: 'api/ready', method: RequestMethod.GET });
    }
  }
}

Module({
  imports: [KnowledgeModule],
  controllers,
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
