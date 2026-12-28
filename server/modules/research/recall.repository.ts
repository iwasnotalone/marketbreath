import { randomUUID } from 'node:crypto';
import { assert } from '../../platform/config.mjs';
import { transaction } from '../../platform/db.mjs';
import type { Database, RecallItem, RecallKind, RecallSnapshot, RecallTask } from './memory.types.ts';

const snapshotSQL = `SELECT s.enabled,i.id,i.kind,i.body AS text,i.updated_at AS "updatedAt",i.expires_at AS "expiresAt"
  FROM recall_settings s LEFT JOIN recall_items i ON i.owner_id=s.owner_id AND i.expires_at>now()
  WHERE s.owner_id=$1 ORDER BY i.updated_at DESC,i.id LIMIT 40`;

type SnapshotRow = {
  enabled: boolean | null; id: string | null; kind: RecallKind | null;
  text: string | null; updatedAt: string | null; expiresAt: string | null;
};

export class RecallRepository {
  private readonly db: Database;
  constructor(db: Database) { this.db = db; }

  async snapshot(owner: string): Promise<RecallSnapshot> {
    return this.snapshotWith(this.db, owner);
  }

  private async snapshotWith(db: Database, owner: string): Promise<RecallSnapshot> {
    const { rows } = await db.query<SnapshotRow>(snapshotSQL, [owner]);
    return {
      enabled: rows[0]?.enabled ?? false,
      items: rows.filter(row => row.id).map(({ enabled, ...item }) => item as unknown as RecallItem),
    };
  }

  async remember(task: RecallTask, slots: Map<string, string>): Promise<void> {
    const owner = task.owner_id;
    const consent = await this.db.query(
      `SELECT 1 FROM recall_settings s JOIN agent_tasks t ON t.owner_id=s.owner_id
        WHERE s.owner_id=$1 AND t.id=$2 AND s.enabled AND t.created_at>s.updated_at FOR UPDATE OF s`,
      [owner, task.id],
    );
    if (!consent.rowCount) return;
    await this.db.query('DELETE FROM recall_items WHERE owner_id=$1 AND expires_at<=now()', [owner]);
    for (const [slot, body] of slots) {
      const episode = slot.startsWith('stock:');
      await this.db.query(
        `INSERT INTO recall_items(id,owner_id,slot,kind,body,updated_at,expires_at)
          SELECT $1,$2,$3,$4,$5,created_at,now()+$6::interval FROM agent_tasks WHERE id=$7 AND owner_id=$2
          ON CONFLICT(owner_id,slot) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at,expires_at=excluded.expires_at
          WHERE recall_items.updated_at<excluded.updated_at`,
        [randomUUID(), owner, slot, episode ? 'episode' : 'preference', body, episode ? '30 days' : '180 days', task.id],
      );
    }
    await this.db.query(
      `DELETE FROM recall_items WHERE owner_id=$1 AND id IN
        (SELECT id FROM recall_items WHERE owner_id=$1 ORDER BY kind DESC,updated_at DESC,id OFFSET 40)`,
      [owner],
    );
  }

  async change(owner: string, enabled: boolean | null, id: string | null, text: string, put: boolean): Promise<RecallSnapshot> {
    return transaction(async (client: Database) => {
      await client.query(
        `INSERT INTO recall_settings(owner_id,enabled,updated_at) VALUES($1,coalesce($2,false),clock_timestamp())
          ON CONFLICT(owner_id) DO UPDATE SET enabled=coalesce($2,recall_settings.enabled),updated_at=clock_timestamp()`,
        [owner, enabled],
      );
      if (id) {
        const where = ' WHERE owner_id=$1 AND id=$2 AND expires_at>now()';
        const result = put
          ? await client.query('UPDATE recall_items SET body=$3,updated_at=clock_timestamp()' + where, [owner, id, text])
          : await client.query('DELETE FROM recall_items' + where, [owner, id]);
        assert(result.rowCount, '记忆不存在', 404);
      } else if (!put) await client.query('DELETE FROM recall_items WHERE owner_id=$1', [owner]);
      return this.snapshotWith(client, owner);
    }, this.db);
  }
}
