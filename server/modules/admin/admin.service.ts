import { assert } from '../../platform/config.mjs';
import type { PostgresAdminRepository } from './postgres.repository.ts';
import type { SqliteAdminRepository } from './sqlite.repository.ts';

export type AdminQuery = Record<string, unknown>;
type Repository = PostgresAdminRepository | SqliteAdminRepository;

function pageOf(query: AdminQuery) {
  return Math.max(1, Math.min(100000, Number.parseInt(String(query.page)) || 1));
}

function windowDays({ days = '7', ...extra }: AdminQuery) {
  assert(!Object.keys(extra).length && (days === '1' || days === '7' || days === '30'), '仅支持 days=1、7 或 30');
  return Number(days);
}

export class AdminService {
  private readonly repository: Repository;
  constructor(repository: Repository) { this.repository = repository; }

  overview() { return this.repository.overview(); }
  async jobs() { return { jobs: await this.repository.jobs() }; }

  async users(query: AdminQuery) {
    const page = pageOf(query);
    const pattern = '%' + String(query.search || '').slice(0, 100) + '%';
    return { page, ...await this.repository.users(pattern, (page - 1) * 20) };
  }

  async usage(query: AdminQuery) {
    const page = pageOf(query);
    return { page, ...await this.repository.usage((page - 1) * 30) };
  }

  private get postgres() {
    if (!('runtime' in this.repository)) throw new Error('PostgreSQL admin routes are not registered');
    return this.repository;
  }

  async feedback(query: AdminQuery) {
    const page = pageOf(query);
    return { page, ...await this.postgres.feedback((page - 1) * 20) };
  }

  metrics(query: AdminQuery) { return this.postgres.metrics(windowDays(query)); }
  effectiveness(query: AdminQuery) { return this.postgres.effectiveness(windowDays(query)); }
  runtime() { return this.postgres.runtime(); }

  async inspect(id: string, userId: string) {
    const { uuid } = await import('../../platform/schemas.mjs');
    const task = await this.postgres.task(uuid.parse(id));
    if (!task) return assert(false, '任务不存在', 404);
    await this.postgres.audit(userId);
    return { task, ...await this.postgres.details(task.id) };
  }
}
