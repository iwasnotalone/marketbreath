import { Controller, Get, Inject, Module, Post, Req, RequestMethod, Res,
  type DynamicModule, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { DailyPicksService, type DailyPicksOptions } from './daily-picks.service.ts';

const base = 'api/daily-picks';
const query = z.strictObject({id:z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/).optional()});
const barsQuery = query.required().extend({code:z.string().regex(/^\d{6}$/)});
const empty = z.strictObject({});
export class DailyPicksController {
  private readonly service: DailyPicksService;
  constructor(service: DailyPicksService) { this.service = service; }

  async list(req: Request, res: Response) {
    const input = query.safeParse(req.query);
    if (!input.success) return res.status(400).json({error:'选股批次参数无效'});
    const {ok,body} = await this.service.list(input.data.id);
    if (!ok) return res.status(503).json(body);
    return res.set('Cache-Control','no-store').json(body);
  }

  async bars(req: Request, res: Response) {
    const input = barsQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({error:'选股批次或股票代码无效'});
    const {ok,body} = await this.service.bars(input.data.id,input.data.code);
    return res.status(ok ? 200 : 503).set('Cache-Control','no-store').json(body);
  }

  scan(req: Request, res: Response) { return this.submit('manual',req,res); }
  now(req: Request, res: Response) { return this.submit('now',req,res); }

  private submit(mode: 'manual' | 'now', req: Request, res: Response) {
    if (!empty.safeParse(req.body).success || Object.keys(req.query).length) {
      return res.status(400).json({error:mode==='manual' ? '手动扫描仅接受空 JSON 对象' : '实时筛选仅接受空 JSON 对象'});
    }
    const {status,body,retry} = this.service.request(mode);
    if (retry !== undefined) res.set('Retry-After',String(retry));
    return res.status(status).json(body);
  }
}
Inject(DailyPicksService)(DailyPicksController,undefined,0);
Controller(base)(DailyPicksController);
const proto = DailyPicksController.prototype;
for (const method of ['list','bars','scan','now'] as const) {
  const route = method==='list' ? Get() : method==='bars' ? Get(method) : Post(method);
  route(proto,method,Object.getOwnPropertyDescriptor(proto,method)!);
  Req()(proto,method,0);
  Res()(proto,method,1);
}

const AUTH = Symbol('daily-picks.auth');
interface Auth { requireAuth: RequestHandler; protectWrite: RequestHandler; requireAdmin: RequestHandler }
export class DailyPicksModule implements NestModule {
  private readonly auth: Auth;
  constructor(auth: Auth) { this.auth = auth; }

  static register(auth: Auth, options: DailyPicksOptions={}): DynamicModule {
    return {
      module: DailyPicksModule,
      controllers: [DailyPicksController],
      providers: [{provide:AUTH,useValue:auth},
        {provide:DailyPicksService,useFactory:() => new DailyPicksService(options)}],
      exports: [DailyPicksService],
    };
  }

  async configure(consumer: MiddlewareConsumer) {
    const {requireAuth,protectWrite,requireAdmin} = this.auth;
    // Controller filters do not see errors thrown by session middleware; route to the global handler.
    async function authenticate(req: Request, res: Response, next: (error?: unknown) => void) {
      try { await requireAuth(req, res, next); }
      catch (error) { next(error); }
    }
    consumer.apply(authenticate).forRoutes({path:base,method:RequestMethod.GET},
      {path:`${base}/bars`,method:RequestMethod.GET});
    consumer.apply(protectWrite,authenticate,requireAdmin).forRoutes({path:`${base}/scan`,method:RequestMethod.POST});
    consumer.apply(protectWrite,authenticate).forRoutes({path:`${base}/now`,method:RequestMethod.POST});
  }
}
Inject(AUTH)(DailyPicksModule,undefined,0);
Module({})(DailyPicksModule);
