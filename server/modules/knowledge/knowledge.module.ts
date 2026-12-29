import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { enabled, AppError } from '../../platform/config.mjs';
import { errors } from '../../platform/bootstrap.mjs';
import { rateLimit } from '../../platform/redis.mjs';
import { KnowledgeController } from './knowledge.controller.ts';
import { KnowledgeRepository, KnowledgeService } from './knowledge.service.ts';

async function repository(): Promise<KnowledgeRepository> {
  if (enabled) return new (await import('./postgres.repository.ts')).PostgresRepository();
  return new (await import('./sqlite.repository.ts')).SqliteRepository();
}

export class KnowledgeModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const {requireAuth, protectWrite} = enabled ? await import('../../platform/auth.mjs') : await import('../auth/sqlite-session.repository.ts');
    async function authenticate(req: Request, res: Response, next: NextFunction) {
      try { await requireAuth(req, res, next); }
      catch (error) { errors(error, req, res, next); }
    }
    async function limit(req: Request & {user: {id: string}}, res: Response, next: NextFunction) {
      try {
        if (enabled && req.method === 'POST' && !await rateLimit('write:' + req.user.id, 30, 60)) {
          throw new AppError('提交过于频繁，请稍后重试', 429);
        }
        next();
      } catch (error) { errors(error, req, res, next); }
    }
    consumer.apply(authenticate, protectWrite, limit).forRoutes(KnowledgeController);
  }
}
Module({controllers: [KnowledgeController], providers: [KnowledgeService, {provide: KnowledgeRepository, useFactory: repository}]})(KnowledgeModule);
