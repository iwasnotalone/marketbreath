import path from 'node:path';
import { enabled } from '../../platform/config.mjs';

interface Job {
  status: string;
  error: string | null;
  input: { question?: string; modelProvider?: string };
  result: { narrative?: string; plan?: unknown; symbol?: unknown; asOf?: unknown;
    metrics?: unknown; checks?: unknown; limitations?: unknown; source?: unknown } | null;
}
interface Conversation { title: string | null }
interface History extends Conversation { jobs: Job[] }

export class DraftRepository {
  async history(owner: string, id: string): Promise<History | undefined> {
    if (enabled) {
      const { pool } = await import('../../platform/db.mjs');
      const conversation = (await pool.query<Conversation>(
        'SELECT title FROM app_conversations WHERE id=$1 AND owner_id=$2', [id, owner])).rows[0];
      if (!conversation) return;
      const { rows } = await pool.query<Job>(`SELECT status,error,input,result FROM agent_tasks
        WHERE owner_id=$1 AND input->>'conversationId'=$2 ORDER BY created_at,id`, [owner, id]);
      return { ...conversation, jobs: rows };
    }
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.DATA_DIR || path.resolve('data'), 'research.sqlite'), { readOnly: true });
    try {
      const conversation = db.prepare('SELECT title FROM conversations WHERE id=? AND owner_id=?').get(id, owner);
      if (!conversation) return;
      const rows = db.prepare(`SELECT status,error,input,result FROM jobs
        WHERE owner_id=? AND json_extract(input,'$.conversationId')=? ORDER BY created_at,rowid`).all(owner, id);
      return {
        title: conversation.title == null ? null : String(conversation.title),
        jobs: rows.map(row => ({
          status: String(row.status), error: row.error == null ? null : String(row.error),
          input: JSON.parse(String(row.input)), result: row.result ? JSON.parse(String(row.result)) : null,
        })),
      };
    } finally { db.close(); }
  }
}
