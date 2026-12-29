import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { join } from 'node:path';
import { authDb } from '../auth/sqlite-session.repository.ts';

function count(db: DatabaseSync, sql: string, ...args: SQLInputValue[]) {
  return db.prepare(sql).get(...args)!.n;
}

export class SqliteAdminRepository {
  private readonly research = new DatabaseSync(join(process.env.DATA_DIR || join(import.meta.dirname, '../../../data'), 'research.sqlite'));
  onModuleDestroy() { this.research.close(); }

  overview() {
    return {
      users: count(authDb, 'SELECT count(*) AS n FROM users'),
      conversations: count(this.research, 'SELECT count(*) AS n FROM conversations WHERE owner_id IS NOT NULL'),
      jobs: count(this.research, 'SELECT count(*) AS n FROM jobs WHERE owner_id IS NOT NULL'),
      failedJobs: count(this.research, "SELECT count(*) AS n FROM jobs WHERE owner_id IS NOT NULL AND status='failed'"),
      events: count(authDb, 'SELECT count(*) AS n FROM usage_events'),
      legacyJobs: count(this.research, 'SELECT count(*) AS n FROM jobs WHERE owner_id IS NULL'),
    };
  }

  users(pattern: string, offset: number) {
    const users = authDb.prepare(`SELECT id,phone,nickname,role,created_at FROM users
      WHERE phone LIKE ? OR nickname LIKE ? ORDER BY created_at DESC,id LIMIT 20 OFFSET ?`)
      .all(pattern, pattern, offset).map(user => ({ ...user,
        jobs: count(this.research, 'SELECT count(*) AS n FROM jobs WHERE owner_id=?', user.id),
        lastUsed: authDb.prepare('SELECT created_at FROM usage_events WHERE user_id=? ORDER BY id DESC LIMIT 1').get(user.id)?.created_at || null,
      }));
    return { users, total: count(authDb, 'SELECT count(*) AS n FROM users WHERE phone LIKE ? OR nickname LIKE ?', pattern, pattern) };
  }

  usage(offset: number) {
    const events = authDb.prepare(`SELECT e.id,e.action,e.status,e.duration_ms,e.created_at,u.phone FROM usage_events e
      LEFT JOIN users u ON u.id=e.user_id ORDER BY e.id DESC LIMIT 30 OFFSET ?`).all(offset);
    return { events, total: count(authDb, 'SELECT count(*) AS n FROM usage_events') };
  }

  jobs() {
    return this.research.prepare(`SELECT id,kind,status,owner_id,created_at,updated_at,json_extract(input,'$.symbol') AS symbol
      FROM jobs WHERE owner_id IS NOT NULL ORDER BY created_at DESC LIMIT 50`).all().map(job => ({ ...job,
        phone: authDb.prepare('SELECT phone FROM users WHERE id=?').get(job.owner_id)?.phone || 'unknown',
      }));
  }
}
