import { setTimeout as delay } from 'node:timers/promises';
import { Catch, Controller, Delete, Get, Header, HttpCode, Inject, Post, Put, Req, Res, UseFilters } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Request, Response } from 'express';
import { sessionUser } from '../../platform/auth.mjs';
import { errors } from '../../platform/bootstrap.mjs';
import { PgResearchService } from './pg.service.mjs';

type Signed = Request & Parameters<typeof sessionUser>[0] & { user: { id: string }; traceId?: string };
class PgResearchErrors {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    errors(error, http.getRequest(), http.getResponse(), http.getNext());
  }
}
Catch()(PgResearchErrors);

export class PgResearchController {
  private readonly service: PgResearchService;
  constructor(service: PgResearchService) { this.service = service; }
  capabilities() { return this.service.capabilities(); }
  stats(req: Signed) { return this.service.stats(req.user.id); }
  conversations(req: Signed) { return this.service.conversations(req.user.id); }
  conversation(req: Signed) { return this.service.conversation(req.user.id, req.params.id); }
  jobs(req: Signed) { return this.service.jobs(req.user.id, req.query.kind); }
  job(req: Signed) { return this.service.job(req.user.id, req.params.id); }
  marketData(req: Signed) { return this.service.marketData(req.user.id, req.params.id); }
  debug(req: Signed) { return this.service.debug(req.user.id, req.params.id); }
  rating(req: Signed) { return this.service.rating(req.user.id, req.params.id, req.method, req.body); }
  saveRating(req: Signed) { return this.rating(req); }
  removeRating(req: Signed) { return this.rating(req); }
  async remove(req: Signed) {
    await this.service.checkWrite(req.user.id);
    return this.service.remove(req.user.id, req.params.id);
  }
  async cancel(req: Signed) {
    await this.service.checkWrite(req.user.id);
    return this.service.cancel(req.user.id, req.params.id);
  }
  async retry(req: Signed) {
    await this.service.checkWrite(req.user.id);
    return this.service.retry(req.user.id, req.params.id, req.body);
  }
  async submit(req: Signed) {
    await this.service.checkWrite(req.user.id);
    return this.service.submit(req.user.id, req.body, req.get('Idempotency-Key'), req.traceId);
  }
  async events(req: Signed, res: Response) {
    const owner = req.user.id;
    const task = await this.service.task(owner, req.params.id);
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const authorized = async () => !res.destroyed && (await sessionUser(req))?.id === owner;
    try {
      for await (const frame of this.service.events(owner, task.id, req.get('Last-Event-ID'), authorized)) {
        if (res.destroyed) break;
        if ('heartbeat' in frame) {
          if (!res.write(': heartbeat\n\n')) break;
          await delay(1000, undefined, { signal: abort.signal });
        } else {
          const prefix = 'id' in frame ? `id: ${frame.id}\n` : '';
          if (!res.write(`${prefix}data: ${frame.data}\n\n`)) break;
        }
      }
    } catch {
      // Once headers are flushed, close the stream rather than emitting JSON.
    } finally {
      if (!res.destroyed) res.end();
    }
  }
}
Controller('api/research')(PgResearchController);
UseFilters(PgResearchErrors)(PgResearchController);
Inject(PgResearchService)(PgResearchController, undefined, 0);
function route(name: keyof PgResearchController, method: MethodDecorator, ...options: MethodDecorator[]) {
  const proto = PgResearchController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  Req()(proto, name, 0);
  if (name === 'events') Res()(proto, name, 1);
  for (const decorator of [method, ...options]) decorator(proto, name, descriptor);
}
route('capabilities', Get('capabilities'));
route('stats', Get('stats'));
route('conversations', Get('conversations'));
route('conversation', Get('conversations/:id'));
route('jobs', Get('jobs'));
route('job', Get('jobs/:id'));
route('marketData', Get('jobs/:id/market-data'));
route('debug', Get('jobs/:id/debug'));
route('events', Get('jobs/:id/events'));
const privateRating = Header('Cache-Control', 'private, no-store');
route('rating', Get('jobs/:id/rating'), privateRating);
route('saveRating', Put('jobs/:id/rating'), privateRating);
route('removeRating', Delete('jobs/:id/rating'), privateRating);
route('remove', Post('jobs/:id/delete'), HttpCode(200));
route('cancel', Post('jobs/:id/cancel'), HttpCode(200));
route('retry', Post('jobs/:id/retry'), HttpCode(202));
route('submit', Post(['chat', 'analysis']), HttpCode(202));
