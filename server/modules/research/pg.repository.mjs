import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pool } from '../../platform/db.mjs';
import { store } from '../../platform/store.mjs';
import { cache, rateLimit } from '../../platform/redis.mjs';

const dataDir = process.env.DATA_DIR || path.resolve('data');

export class PgResearchRepository {
  tasks = store;
  limit = rateLimit;
  cache = cache;
  async postgresReady() { await pool.query('SELECT 1 FROM app_migrations LIMIT 1'); }
  async redisReady() { await (await this.cache()).ping(); }

  async stats(owner) {
    const { rows } = await pool.query(`SELECT (SELECT count(*)::int FROM app_conversations WHERE owner_id=$1) AS conversations,
      count(*) FILTER(WHERE kind='analysis')::int AS analysis, count(*) FILTER(WHERE kind='backtest')::int AS backtests
      FROM agent_tasks WHERE owner_id=$1 AND deleted_at IS NULL`, [owner]);
    return rows[0];
  }
  async conversations(owner) {
    return (await pool.query('SELECT * FROM app_conversations WHERE owner_id=$1 ORDER BY updated_at DESC LIMIT 100', [owner])).rows;
  }
  async conversation(id) {
    return (await pool.query('SELECT * FROM app_conversations WHERE id=$1', [id])).rows[0];
  }
  async history(owner, id) {
    return (await pool.query(`SELECT * FROM agent_tasks WHERE owner_id=$1 AND input->>'conversationId'=$2 ORDER BY created_at,id`, [owner, id])).rows;
  }
  async jobs(owner, kind) {
    return (await pool.query('SELECT * FROM agent_tasks WHERE owner_id=$1 AND kind=$2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 50', [owner, kind])).rows;
  }
  async rating(id, owner) {
    const { rows } = await pool.query('SELECT useful,tools_ok AS "toolsOk" FROM answer_ratings WHERE task_id=$1 AND owner_id=$2', [id, owner]);
    return rows[0] ?? null;
  }
  async saveRating(id, owner, useful, toolsOk) {
    const { rows } = await pool.query(`INSERT INTO answer_ratings(task_id,owner_id,useful,tools_ok) VALUES($1,$2,$3,$4)
      ON CONFLICT(task_id) DO UPDATE SET useful=excluded.useful,tools_ok=excluded.tools_ok,updated_at=now()
      WHERE answer_ratings.owner_id=excluded.owner_id RETURNING useful,tools_ok AS "toolsOk"`, [id, owner, useful, toolsOk]);
    return rows[0];
  }
  async removeRating(id, owner) {
    await pool.query('DELETE FROM answer_ratings WHERE task_id=$1 AND owner_id=$2', [id, owner]);
  }
  async debug(id) {
    const [attempts, calls, retrieval, outbox, tools] = await Promise.all([
      pool.query('SELECT * FROM task_attempts WHERE task_id=$1 ORDER BY number', [id]),
      pool.query('SELECT * FROM model_calls WHERE task_id=$1 ORDER BY started_at', [id]),
      pool.query('SELECT * FROM retrieval_runs WHERE task_id=$1 ORDER BY created_at', [id]),
      pool.query('SELECT * FROM task_outbox WHERE task_id=$1 ORDER BY created_at', [id]),
      pool.query('SELECT * FROM tool_runs WHERE task_id=$1 ORDER BY started_at', [id]),
    ]);
    return { attempts: attempts.rows, calls: calls.rows, retrieval: retrieval.rows, outbox: outbox.rows, tools: tools.rows };
  }
  async version(id, owner) {
    return (await pool.query(`SELECT v.*,b.title FROM knowledge_versions v JOIN knowledge_bases b ON b.id=v.base_id
      WHERE v.id=$1 AND b.owner_id=$2`, [id, owner])).rows[0];
  }
  async universe() {
    try {
      const dir = path.join(dataDir, 'research-cache');
      const files = (await readdir(dir)).filter(x => /^universe-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort();
      return files.length ? JSON.parse(await readFile(path.join(dir, files.at(-1)), 'utf8')) : [];
    } catch { return []; }
  }
}
