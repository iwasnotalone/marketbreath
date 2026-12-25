import { randomUUID } from 'node:crypto';
import { pool } from '../../platform/db.mjs';

interface FeedbackRow {
  id: string;
  content: string;
  created_at: Date;
}

export class FeedbackRepository {
  async insert(ownerId: string, content: string): Promise<FeedbackRow> {
    const result = await pool.query(
      'INSERT INTO user_feedback(id,owner_id,content) VALUES($1,$2,$3) RETURNING id,content,created_at',
      [randomUUID(), ownerId, content],
    );
    return result.rows[0];
  }
}
