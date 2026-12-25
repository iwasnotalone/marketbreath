import { Controller, Get, Inject, Query, Res, Req } from '@nestjs/common';
import { BreadthService } from './breadth.service.ts';

interface Response {
  set(name: string, value: string): void;
  status(code: number): Response;
  json(body: unknown): void;
}

async function uncached<T>(response: Response, result: Promise<T>) {
  const payload = await result;
  response.set('Cache-Control', 'no-store');
  return payload;
}

export class BreadthController {
  private readonly service: BreadthService;
  constructor(service: BreadthService) { this.service = service; }

  health() { return this.service.health(); }
  intraday(response: Response) { return this.service.intraday(response); }
  index(response: Response) { return uncached(response, this.service.index()); }
  backfill(response: Response) {
    response.set('Cache-Control', 'no-store');
    return this.service.backfill();
  }
  period(response: Response, request: { path: string }) {
    return uncached(response, this.service.period(request.path.endsWith('/year') ? 'year' : 'month'));
  }
  breadth(response: Response, query: Record<string, unknown>) {
    return uncached(response, this.service.breadth(query));
  }
}
Inject(BreadthService)(BreadthController, undefined, 0);
Controller('api')(BreadthController);
const prototype = BreadthController.prototype;
function route(method: keyof BreadthController, path: string | string[]) {
  Get(path)(prototype, method, Object.getOwnPropertyDescriptor(prototype, method)!);
}
route('health', 'health');
route('intraday', 'breadth/intraday');
Res()(prototype, 'intraday', 0);
route('index', 'index/csi-all-share');
route('backfill', 'backfill-status');
route('period', ['breadth/month', 'breadth/year']);
route('breadth', 'breadth');
for (const method of ['index', 'backfill', 'period', 'breadth']) {
  Res({ passthrough: true })(prototype, method, 0);
}
Req()(prototype, 'period', 1);
Query()(prototype, 'breadth', 1);
