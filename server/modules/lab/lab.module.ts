import { Inject, Module, type DynamicModule, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { LabController } from './lab.controller.ts';
import { createLabService } from './lab.service.mjs';
import { loadAuth } from './lab.runtime.mjs';
import type { LabOptions } from './lab.types.ts';

const OPTIONS = Symbol('lab.options');
export class LabModule implements NestModule {
  private readonly options: LabOptions;
  constructor(options: LabOptions) { this.options = options; }

  static register(options: LabOptions): DynamicModule {
    return {module:LabModule,providers:[{provide:OPTIONS,useValue:options}]};
  }

  configure(consumer: MiddlewareConsumer) {
    const {protectWrite,requireAuth}=this.options.auth;
    if(typeof protectWrite!=='function'||typeof requireAuth!=='function')throw new Error('实验室需要 protectWrite 与 requireAuth');
    consumer.apply(protectWrite,requireAuth).forRoutes(LabController);
  }
}
Inject(OPTIONS)(LabModule,undefined,0);
Module({
  controllers:[LabController],
  providers:[
    {provide:OPTIONS,useFactory:async()=>{
      const auth=await loadAuth();
      return {auth,limit:auth.rateLimit};
    }},
    {provide:createLabService,inject:[OPTIONS],useFactory:createLabService},
  ],
})(LabModule);
