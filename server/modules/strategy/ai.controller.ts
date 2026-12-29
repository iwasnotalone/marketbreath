import {Catch,Controller,Get,HttpCode,Inject,Module,Post,Req,Res,UseFilters} from '@nestjs/common';
import type {ArgumentsHost,MiddlewareConsumer,NestModule} from '@nestjs/common';
import type {RequestHandler,Response} from 'express';
import {z} from 'zod';
import {enabled} from '../../platform/config.mjs';
import {AiStrategyService} from './ai.service.ts';

type Session={user:{id:string};body:unknown;params:{id:string}};
function fail(error:unknown,res:Response){
  if(error instanceof z.ZodError)return res.status(400).json({error:error.issues.map(x=>x.message).join('；')});
  const status=error instanceof Error && 'status' in error && typeof error.status==='number'?error.status:500;
  return res.status(status).json({error:error instanceof Error?error.message:String(error)});
}
class AiErrors {
  catch(error:unknown,host:ArgumentsHost){fail(error,host.switchToHttp().getResponse());}
}
Catch()(AiErrors);

export class AiStrategyController {
  private readonly service:AiStrategyService;
  constructor(service:AiStrategyService){this.service=service;}
  async list(req:Session){return {versions:await this.service.list(req.user.id)};}
  preview(req:Session){return this.service.preview(req.body);}
  create(req:Session){return this.service.create(req.body,req.user.id);}
  version(req:Session){return this.service.version(req.params.id,req.user.id);}
  async draft(req:Session,res:Response){
    const controller=new AbortController();
    const close=()=>{if(!res.writableEnded)controller.abort();};
    res.on('close',close);
    try{return await this.service.draft(req.body,req.user.id,controller.signal);}
    finally{res.off('close',close);}
  }
  async script(req:Session,res:Response){
    const version=await this.version(req);
    res.set('Content-Disposition',`attachment; filename="strategy-${version.id}.py"`).type('text/x-python').send(version.code);
  }
  async bundle(req:Session,res:Response){
    const {id,content}=await this.service.bundle(req.params.id,req.user.id);
    res.set('Content-Disposition',`attachment; filename="backtest-${id}.zip"`).type('application/zip').send(content);
  }
}
Inject(AiStrategyService)(AiStrategyController,undefined,0);
Controller('api/ai-strategies')(AiStrategyController);
UseFilters(AiErrors)(AiStrategyController);
const proto=AiStrategyController.prototype;
function route(key:keyof AiStrategyController,method:MethodDecorator){
  const descriptor=Object.getOwnPropertyDescriptor(proto,key)!;
  method(proto,key,descriptor);
  Req()(proto,key,0);
  if(key==='draft'||key==='preview')HttpCode(200)(proto,key,descriptor);
}
route('list',Get());
route('preview',Post('preview'));
route('draft',Post('draft'));
Res({passthrough:true})(proto,'draft',1);
route('create',Post('versions'));
route('version',Get('versions/:id'));
route('script',Get('versions/:id/script'));
Res()(proto,'script',1);
route('bundle',Get('runs/:id/bundle'));
Res()(proto,'bundle',1);

export class AiStrategyModule implements NestModule {
  async configure(consumer:MiddlewareConsumer){
    const auth=enabled?await import('../../platform/auth.mjs'):await import('../auth/sqlite-session.repository.ts');
    const authenticate:RequestHandler=async(req,res,next)=>{
      try{await auth.requireAuth(req,res,next);}
      catch(error){fail(error,res);}
    };
    const noStore:RequestHandler=(_req,res,next)=>{res.set('Cache-Control','no-store');next();};
    consumer.apply(authenticate,auth.protectWrite,noStore).forRoutes(AiStrategyController);
  }
}
Module({controllers:[AiStrategyController],providers:[AiStrategyService]})(AiStrategyModule);
