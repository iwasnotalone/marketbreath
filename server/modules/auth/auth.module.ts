import { Module, type MiddlewareConsumer } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { enabled } from '../../platform/config.mjs';
import { AuthController } from './auth.controller.ts';
import { SessionService } from './session.service.ts';
import { writeProtection } from './guards.ts';

export class AuthModule {
  configure(consumer: MiddlewareConsumer) {
    const protect = writeProtection(enabled?'postgres':'sqlite');
    const noStore = (_req:Request,res:Response,next:NextFunction) => {
      res.set('Cache-Control','no-store');
      next();
    };
    consumer.apply(...(enabled?[protect,noStore]:[noStore,protect])).forRoutes(AuthController);
  }
}
Module({
  controllers:[AuthController],
  providers:[{provide:SessionService,useFactory:async()=>{
    const backend=enabled ? await import('./postgres-session.repository.ts') : await import('./sqlite-session.repository.ts');
    return new SessionService(backend.sessions);
  }}]
})(AuthModule);
