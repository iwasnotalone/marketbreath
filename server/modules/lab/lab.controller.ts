import { Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { createLabService, failure } from './lab.service.mjs';
import type { LabRequest } from './lab.types.ts';

type LabService = ReturnType<typeof createLabService>;
export class LabController {
  private readonly service: LabService;
  constructor(service: LabService) { this.service = service; }

  private async reply<T>(res:Response, action:()=>Promise<T>, status:number|((body:T)=>number)=200) {
    res.set('Cache-Control','no-store');
    try {
      const body=await action();
      return res.status(typeof status==='number'?status:status(body)).json(body);
    } catch(error) {
      const {status,error:message}=failure(error);
      if(res.headersSent)return;
      const retry=(error as {retry?:number}|null)?.retry;
      if(status===429&&Number.isFinite(retry))res.set('Retry-After',String(retry));
      return res.status(status).json({error:message});
    }
  }

  create(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.create(req.user.id,req.body),201);
  }
  get(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.get(req.user.id,req.params.id));
  }
  message(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.message(req.user.id,req.params.id,req.body),body=>body.replay?200:201);
  }
  confirm(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.confirm(req.user.id,req.params.id,req.body));
  }
  script(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.script(req.user.id,req.params.id),201);
  }
  run(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.run(req.user.id,req.params.id),body=>body.run.ok?201:422);
  }
  runs(req:LabRequest,res:Response) {
    return this.reply(res,()=>this.service.runs(req.user.id,req.params.id));
  }
}
Inject(createLabService)(LabController,undefined,0);
Controller('api/research/lab/conversations')(LabController);
const proto=LabController.prototype;
const routes={create:Post(),get:Get(':id'),message:Post(':id/messages'),confirm:Post(':id/confirm'),
  script:Post(':id/script'),run:Post(':id/run'),runs:Get(':id/runs')};
for(const [name,route] of Object.entries(routes)){
  route(proto,name,Object.getOwnPropertyDescriptor(proto,name)!);
  Req()(proto,name,0);
  Res()(proto,name,1);
}
