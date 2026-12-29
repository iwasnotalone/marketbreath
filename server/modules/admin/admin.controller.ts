import { Catch, Controller, Get, Inject, Module, Param, Query, Req, UseFilters,
  type ArgumentsHost, type MiddlewareConsumer } from '@nestjs/common';
import { enabled } from '../../platform/config.mjs';
import { AdminService, type AdminQuery } from './admin.service.ts';

export class AdminController {
  private readonly service: AdminService;
  constructor(service: AdminService) { this.service = service; }

  overview() { return this.service.overview(); }
  users(query: AdminQuery) { return this.service.users(query); }
  usage(query: AdminQuery) { return this.service.usage(query); }
  jobs() { return this.service.jobs(); }
  feedback(query: AdminQuery) { return this.service.feedback(query); }
  runtime() { return this.service.runtime(); }
  inspect(id: string, request: { user: { id: string } }) { return this.service.inspect(id, request.user.id); }
  effectiveness(query: AdminQuery) { return this.service.effectiveness(query); }
  metrics(query: AdminQuery) { return this.service.metrics(query); }
}

class PlatformErrors {
  async catch(error: unknown, host: ArgumentsHost) {
    const { errors } = await import('../../platform/bootstrap.mjs');
    const http = host.switchToHttp();
    errors(error, http.getRequest(), http.getResponse(), http.getNext());
  }
}
Catch()(PlatformErrors);
Inject(AdminService)(AdminController, undefined, 0);
Controller('api/admin')(AdminController);
const prototype = AdminController.prototype;
function route(method: keyof AdminController, path: string = method) {
  Get(path)(prototype, method, Object.getOwnPropertyDescriptor(prototype, method)!);
}
route('overview');
route('jobs');
route('users');
route('usage');
Query()(prototype, 'users', 0);
Query()(prototype, 'usage', 0);
if (enabled) {
  UseFilters(PlatformErrors)(AdminController);
  route('feedback');
  route('runtime');
  route('inspect', 'runtime/:id');
  route('effectiveness', 'agent-effectiveness');
  route('metrics', 'agent-metrics');
  for (const method of ['feedback', 'effectiveness', 'metrics']) Query()(prototype, method, 0);
  Param('id')(prototype, 'inspect', 0);
  Req()(prototype, 'inspect', 1);
}

const repository = Symbol('AdminRepository');
async function loadRepository() {
  if (enabled) return new (await import('./postgres.repository.ts')).PostgresAdminRepository();
  return new (await import('./sqlite.repository.ts')).SqliteAdminRepository();
}

export class AdminModule {
  async configure(consumer: MiddlewareConsumer) {
    const prefix = 'api/admin/{*path}';
    if (!enabled) {
      const auth = await import('../auth/sqlite-session.repository.ts');
      const { requireAdmin } = await import('../auth/guards.ts');
      consumer.apply(auth.requireAuth, requireAdmin).forRoutes(prefix);
      return;
    }
    const { requireAuth, requireAdmin } = await import('../../platform/auth.mjs');
    // Controller filters do not see errors thrown by session middleware.
    async function authenticate(...args: Parameters<typeof requireAuth>) {
      try { await requireAuth(...args); }
      catch (error) {
        const { errors } = await import('../../platform/bootstrap.mjs');
        errors(error, ...args);
      }
    }
    consumer.apply(authenticate, requireAdmin).forRoutes(prefix);
  }
}
Inject(repository)(AdminService, undefined, 0);
Module({
  controllers: [AdminController],
  providers: [{ provide: repository, useFactory: loadRepository }, AdminService],
})(AdminModule);
