import path from 'node:path';
import { enabled } from '../../platform/config.mjs';
import type { strategySchema } from './strategy-schema.ts';

type Strategy = ReturnType<typeof strategySchema.parse>;
type Row = { id: string; created_at: string; payload: string };
type Job = { id: string; input: { modelProvider?: 'deepseek' | 'chatgpt'; question?: string; symbol?: string }; result: unknown };

const DDL = [
  'CREATE TABLE IF NOT EXISTS trading_strategies (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS trading_strategies_owner ON trading_strategies(owner_id)',
];

// Lazy so importing the strategy module never opens a database at bootstrap.
let pg: any = null;
let sqlite: any = null;
let ready: Promise<void> | null = null;
async function db(): Promise<void> {
  if (ready) return ready;
  return ready = (async () => {
    if (enabled) {
      pg = (await import('../../platform/db.mjs')).pool;
      for (const sql of DDL) await pg.query(sql);
    } else {
      sqlite = (await import('../auth/sqlite-session.repository.ts')).authDb;
      for (const sql of DDL) sqlite.exec(sql);
    }
  })();
}

async function rows<T = Row>(sql: string, args: string[]): Promise<T[]> {
  await db();
  let i = 0;
  if (pg) return (await pg.query(sql.replaceAll('?', () => `$${++i}`), args)).rows as T[];
  return sqlite.prepare(sql).all(...args) as T[];
}
function view(row: Row) {
  return { ...JSON.parse(row.payload) as Strategy, id: row.id, createdAt: row.created_at };
}
export async function getStrategy(id: string, owner: string) {
  const [row] = await rows('SELECT * FROM trading_strategies WHERE id=? AND owner_id=?', [id, owner]);
  return row ? view(row) : null;
}

export class TradingRepository {
  get = getStrategy;
  async list(owner: string) {
    return (await rows('SELECT * FROM trading_strategies WHERE owner_id=? ORDER BY created_at DESC,id', [owner])).map(view);
  }
  async insert(id: string, owner: string, value: Strategy, createdAt: string) {
    await db();
    const args = [id, owner, JSON.stringify(value), createdAt];
    if (pg) await pg.query('INSERT INTO trading_strategies VALUES($1,$2,$3,$4)', args);
    else sqlite.prepare('INSERT INTO trading_strategies VALUES(?,?,?,?)').run(...args);
  }
  async update(id: string, owner: string, value: Strategy) {
    const [row] = await rows('UPDATE trading_strategies SET payload=? WHERE id=? AND owner_id=? RETURNING *', [JSON.stringify(value), id, owner]);
    return row ? view(row) : null;
  }
  async remove(id: string, owner: string) {
    const deleted = await rows<{id: string}>('DELETE FROM trading_strategies WHERE id=? AND owner_id=? RETURNING id', [id, owner]);
    return deleted.length > 0;
  }
  async sourceJob(id: string, owner: string): Promise<Job | null> {
    await db();
    if (pg) return (await pg.query("SELECT * FROM agent_tasks WHERE id=$1 AND owner_id=$2 AND kind='analysis' AND status='completed'", [id, owner])).rows[0] ?? null;
    const { DatabaseSync } = await import('node:sqlite');
    const database = new DatabaseSync(path.join(process.env.DATA_DIR || path.resolve('data'), 'research.sqlite'), { readOnly: true });
    try {
      const row = database.prepare("SELECT * FROM jobs WHERE id=? AND owner_id=? AND kind='analysis' AND status='completed'").get(id, owner) as {id: string; input: string; result: string} | undefined;
      return row ? { id: row.id, input: JSON.parse(row.input), result: JSON.parse(row.result) } : null;
    } finally { database.close(); }
  }
}
