import { Module } from '@nestjs/common';
import type { ErrorRequestHandler, Express, RequestHandler } from 'express';
import type { Runtime } from '../../infrastructure/runtime.ts';
import { createReverseStudy } from '../../reverse-study.mjs';
import { createShapePool } from '../../shape-pool.mjs';

// JS inference sees only synchronous defaults; both handlers await the limiter.
type Limiter = (key: string, limit: number, seconds: number) => boolean | Promise<boolean>;
type StudyFactory = (options: { rateLimit?: Limiter }) => RequestHandler;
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

export class ResearchModule {
  async mount(app: Express, { auth, research, platform }: Runtime) {
    const { protectWrite, requireAuth } = auth;
    const rateLimit = platform ? (await import('../../platform/redis.mjs')).rateLimit : undefined;
    app.use(['/api/research/reverse-study', '/api/research/shape-pool'], bodyErrors);
    app.post('/api/research/reverse-study', protectWrite, requireAuth, (createReverseStudy as StudyFactory)({rateLimit}));
    app.post('/api/research/shape-pool', protectWrite, requireAuth, (createShapePool as StudyFactory)({rateLimit}));
    const { createLab } = await import('../../lab.mjs');
    app.use('/api/research/lab', (createLab as LabFactory)({auth: {requireAuth, protectWrite}, limit: rateLimit}));
    app.use('/api/research', protectWrite, research);
    if (platform) {
      app.use('/api/knowledge', platform.knowledgeRouter);
      app.get('/api/ready', platform.readiness);
    } else {
      app.use('/api/knowledge', (await import('../../knowledge.mjs')).default);
    }
  }
}
Module({})(ResearchModule);