import { Catch, Controller, Get, HttpCode, Inject, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Request, Response } from 'express';
import { errors } from '../../platform/bootstrap.mjs';
import { KnowledgeService } from './knowledge.service.ts';

type Signed = Request<Record<string, string>, unknown, {enabled?: unknown}> & {user: {id: string}; traceId?: string};
class KnowledgeErrors {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    return errors(error, http.getRequest(), http.getResponse(), http.getNext());
  }
}
Catch()(KnowledgeErrors);

export class KnowledgeController {
  private readonly service: KnowledgeService;
  constructor(service: KnowledgeService) { this.service = service; }
  list(req: Signed) { return this.service.list(req.user.id); }
  detail(req: Signed) { return this.service.detail(req.user.id, req.params.id); }
  change(req: Signed) { return this.service.change(req.user.id, req.params.id, req.params.action, req.body?.enabled); }
  async save(req: Signed, res: Response) {
    const saved = await this.service.save(req.user.id, req.body, req.traceId);
    return res.status(saved.task === null ? 201 : 202).json(saved);
  }
}
Controller('api/knowledge')(KnowledgeController);
Inject(KnowledgeService)(KnowledgeController, undefined, 0);
UseFilters(KnowledgeErrors)(KnowledgeController);
function route(name: keyof KnowledgeController, method: MethodDecorator) {
  const proto = KnowledgeController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  Req()(proto, name, 0);
  if (name === 'save') Res()(proto, name, 1);
  else HttpCode(200)(proto, name, descriptor);
  method(proto, name, descriptor);
}
route('list', Get());
route('detail', Get(':id'));
route('change', Post(':id/:action'));
route('save', Post());
