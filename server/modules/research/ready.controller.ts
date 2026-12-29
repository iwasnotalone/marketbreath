import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PgResearchService } from './pg.service.mjs';

export class ReadyController {
  private readonly service: PgResearchService;
  constructor(service: PgResearchService) { this.service = service; }
  async check(res: Response) {
    const result = await this.service.readiness();
    res.status(result.status === 'ready' ? 200 : 503).json(result);
  }
}
Controller('api/ready')(ReadyController);
Inject(PgResearchService)(ReadyController, undefined, 0);
Res()(ReadyController.prototype, 'check', 0);
Get()(ReadyController.prototype, 'check', Object.getOwnPropertyDescriptor(ReadyController.prototype, 'check')!);
