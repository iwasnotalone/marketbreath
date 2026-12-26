import type { Database, MemoryDocument } from './memory.types.ts';

const empty: MemoryDocument = { text: '', updatedAt: null };

export class MemoryRepository {
  private readonly db: Database;
  constructor(db: Database) { this.db = db; }

  async read(owner: string): Promise<MemoryDocument> {
    const { rows } = await this.db.query<{ text: string; updatedAt: string | null }>(
      'SELECT body AS text,updated_at AS "updatedAt" FROM research_memory WHERE owner_id=$1', [owner],
    );
    return rows[0] ?? empty;
  }

  async upsert(owner: string, text: string): Promise<MemoryDocument> {
    const { rows } = await this.db.query<{ text: string; updatedAt: string | null }>(
      `INSERT INTO research_memory(owner_id,body) VALUES($1,$2)
        ON CONFLICT(owner_id) DO UPDATE SET body=excluded.body,updated_at=now()
        RETURNING body AS text,updated_at AS "updatedAt"`, [owner, text],
    );
    return rows[0];
  }

  async clear(owner: string): Promise<MemoryDocument> {
    await this.db.query('DELETE FROM research_memory WHERE owner_id=$1', [owner]);
    return empty;
  }
}
