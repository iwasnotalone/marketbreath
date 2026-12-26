// Strictly-typed port of the legacy SQLite research store (server/research-store.mjs).
// Keeps the synchronous node:sqlite DatabaseSync API and the exact legacy schema
// upgrade path (owner_id columns, jobs_conversation index, analysis backfill), only
// adding type annotations and a typed stats() accessor so callers never touch raw SQL.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Database, Job, Conversation, Event, ResearchStats } from './sqlite-research.types.ts';

interface JobRow {
  id: string;
  kind: string;
  status: string;
  input: string;
  result: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  owner_id: string | null;
}

interface ConversationRow {
  id: string;
  title: string;
  context: string;
  created_at: string;
  updated_at: string;
  owner_id: string | null;
}

interface EventRow {
  seq: number;
  type: string;
  payload: string;
  created_at: string;
}

export class ResearchStore {
  private readonly db: Database;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,status TEXT NOT NULL,input TEXT NOT NULL,result TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,job_id TEXT NOT NULL,type TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,context TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS jobs_conversation ON jobs(json_extract(input,'$.conversationId'),created_at);`);
    for (const table of ['jobs', 'conversations']) {
      if (!this.db.prepare(`PRAGMA table_info(${table})`).all().some((x) => x.name === 'owner_id')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN owner_id TEXT`);
      }
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(owner_id); CREATE INDEX IF NOT EXISTS conversations_owner ON conversations(owner_id);');
    const old = this.db.prepare("SELECT input,created_at FROM jobs WHERE kind='analysis' AND json_extract(input,'$.conversationId') IS NOT NULL ORDER BY created_at,rowid").all();
    for (const row of old) {
      const input = JSON.parse(row.input as string) as Record<string, unknown>;
      this.db.prepare('INSERT OR IGNORE INTO conversations(id,title,context,created_at,updated_at) VALUES(?,?,?,?,?)').run(
        input.conversationId as string,
        String((input.question as string | undefined) || '股票研究').slice(0, 60),
        JSON.stringify(input),
        row.created_at as string,
        row.created_at as string,
      );
    }
  }

  create(kind: string, input: Record<string, unknown>, ownerId: string | null = null): string {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO jobs(id,kind,status,input,result,error,created_at,updated_at,owner_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, kind, 'queued', JSON.stringify(input), null, null, now, now, ownerId);
    return id;
  }

  get(id: string): Job | null {
    const r = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as unknown as JobRow | undefined;
    return r ? {
      id: r.id,
      ownerId: r.owner_id,
      kind: r.kind,
      status: r.status,
      input: JSON.parse(r.input) as Record<string, unknown>,
      result: r.result ? JSON.parse(r.result) : null,
      error: r.error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    } : null;
  }

  list(kind: string, ownerId: string | null = null): Job[] {
    return this.db.prepare('SELECT id FROM jobs WHERE kind=? AND owner_id IS ? ORDER BY created_at DESC LIMIT 30')
      .all(kind, ownerId).map((r) => this.get(r.id as string)!);
  }

  conversation(id: string): Conversation | null {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id) as unknown as ConversationRow | undefined;
    return row ? {
      id: row.id,
      ownerId: row.owner_id,
      title: row.title,
      context: JSON.parse(row.context) as Record<string, unknown>,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } : null;
  }

  conversations(ownerId: string | null = null): Conversation[] {
    return this.db.prepare('SELECT id FROM conversations WHERE owner_id IS ? ORDER BY updated_at DESC,rowid DESC LIMIT 100')
      .all(ownerId).map((r) => this.conversation(r.id as string)!);
  }

  conversationJobs(id: string): Job[] {
    return this.db.prepare("SELECT id FROM jobs WHERE kind='analysis' AND json_extract(input,'$.conversationId')=? ORDER BY created_at,rowid")
      .all(id).map((r) => this.get(r.id as string)!);
  }

  saveConversation(id: string, input: Record<string, unknown>, ownerId: string | null = null): void {
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO conversations(id,title,context,created_at,updated_at,owner_id) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET context=excluded.context,updated_at=excluded.updated_at')
      .run(id, String((input.question as string | undefined) || '股票研究').slice(0, 60), JSON.stringify(input), now, now, ownerId);
  }

  update(id: string, status: string, result: unknown = null, error: string | null = null): void {
    this.db.prepare('UPDATE jobs SET status=?,result=?,error=?,updated_at=? WHERE id=?')
      .run(status, result ? JSON.stringify(result) : null, error, new Date().toISOString(), id);
  }

  event(id: string, type: string, payload: unknown): void {
    this.db.prepare('INSERT INTO events(job_id,type,payload,created_at) VALUES(?,?,?,?)')
      .run(id, type, JSON.stringify(payload), new Date().toISOString());
  }

  events(id: string, after: number = 0): Event[] {
    return this.db.prepare('SELECT * FROM events WHERE job_id=? AND seq>? ORDER BY seq')
      .all(id, after).map((r) => {
        const row = r as unknown as EventRow;
        return { seq: row.seq, type: row.type, payload: JSON.parse(row.payload) as Record<string, unknown>, time: row.created_at };
      });
  }

  recover(): void {
    const rows = this.db.prepare("SELECT id FROM jobs WHERE status IN ('queued','running')").all();
    for (const row of rows) {
      const id = row.id as string;
      this.update(id, 'failed', null, '服务重启中断了任务，请手动重新提交');
      this.event(id, 'failed', { message: '服务重启中断了任务，请手动重新提交' });
    }
  }

  stats(ownerId: string): ResearchStats {
    const count = (sql: string): number => this.db.prepare(sql).get(ownerId)?.n as number;
    return {
      conversations: count('SELECT count(*) AS n FROM conversations WHERE owner_id=?'),
      analysis: count("SELECT count(*) AS n FROM jobs WHERE owner_id=? AND kind='analysis'"),
      backtests: count("SELECT count(*) AS n FROM jobs WHERE owner_id=? AND kind='backtest'"),
    };
  }

  close(): void {
    this.db.close();
  }
}
