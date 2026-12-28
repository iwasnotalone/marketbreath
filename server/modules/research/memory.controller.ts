import { Catch, Controller, Delete, Get, HttpCode, Inject, Put, Req, UseFilters } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Request } from 'express';
import { errors } from '../../platform/bootstrap.mjs';
import { assert } from '../../platform/config.mjs';
import { isWellFormed } from './memory.types.ts';
import { MemoryService } from './memory.service.ts';
import { RecallService } from './recall.service.ts';

type Body = { text?: unknown; enabled?: unknown };
type Signed = Request<Record<string, string>, unknown, Body> & { user: { id: string } };

class MemoryErrors {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    return errors(error, http.getRequest(), http.getResponse(), http.getNext());
  }
}
Catch()(MemoryErrors);

export class MemoryController {
  private readonly memory: MemoryService;
  private readonly recall: RecallService;
  constructor(memory: MemoryService, recall: RecallService) { this.memory = memory; this.recall = recall; }

  read(req: Signed) { return this.memory.read(req.user.id); }
  save(req: Signed) { return this.memory.save(req.user.id, req.body?.text); }
  clear(req: Signed) { return this.memory.clear(req.user.id); }
  snapshot(req: Signed) { return this.recall.snapshot(req.user.id); }

  private change(req: Signed) {
    const id = req.params.id;
    const put = req.method === 'PUT';
    const raw = req.body?.enabled;
    if (!id && put) assert(typeof raw === 'boolean', '请指定自动记忆开关');
    const enabled = (!id && put ? raw : null) as boolean | null;
    if (id) assert(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id), '记忆不存在', 404);
    const text = typeof req.body?.text === 'string' ? (req.body.text as string).trim() : '';
    if (id && put) assert(text && isWellFormed(text) && !text.includes('\0') && [...text].length <= 160, '记忆须为 1–160 字');
    return this.recall.change(req.user.id, enabled, id, text, put);
  }
  put(req: Signed) { return this.change(req); }
  del(req: Signed) { return this.change(req); }
}
Controller('api/research')(MemoryController);
Inject(MemoryService)(MemoryController, undefined, 0);
Inject(RecallService)(MemoryController, undefined, 1);
UseFilters(MemoryErrors)(MemoryController);

const proto = MemoryController.prototype;
function wire(name: keyof MemoryController, deco: MethodDecorator) {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  Req()(proto, name, 0);
  HttpCode(200)(proto, name, descriptor);
  deco(proto, name, descriptor);
}
wire('read', Get('memory'));
wire('save', Put('memory'));
wire('clear', Delete('memory'));
wire('snapshot', Get('recall'));
wire('put', Put(['recall', 'recall/:id']));
wire('del', Delete(['recall', 'recall/:id']));
