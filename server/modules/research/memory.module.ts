import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { errors } from '../../platform/bootstrap.mjs';
import { pool } from '../../platform/db.mjs';
import { MemoryController } from './memory.controller.ts';
import { MemoryRepository } from './memory.repository.ts';
import { MemoryService } from './memory.service.ts';
import { RecallRepository } from './recall.repository.ts';
import { RecallService } from './recall.service.ts';

export class MemoryModule implements NestModule {
  async configure(consumer: MiddlewareConsumer) {
    const { requireAuth, protectWrite } = await import('../../platform/auth.mjs');
    async function authenticate(req: Request, res: Response, next: NextFunction) {
      try { await requireAuth(req, res, next); }
      catch (error) { errors(error, req, res, next); }
    }
    function noStore(_req: Request, res: Response, next: NextFunction) {
      res.set('Cache-Control', 'no-store');
      next();
    }
    consumer.apply(authenticate, protectWrite, noStore).forRoutes(MemoryController);
  }
}
Module({
  controllers: [MemoryController],
  providers: [
    { provide: MemoryRepository, useFactory: () => new MemoryRepository(pool) },
    { provide: RecallRepository, useFactory: () => new RecallRepository(pool) },
    MemoryService,
    RecallService,
  ],
})(MemoryModule);
