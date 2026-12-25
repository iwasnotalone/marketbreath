import { pool } from '../../platform/db.mjs';
import { agentEffectiveness } from '../../platform/effectiveness.mjs';
import { agentMetrics } from '../../platform/observability.mjs';

export class PostgresAdminRepository {
  effectiveness(days: number) { return agentEffectiveness(pool, days); }
  metrics(days: number) { return agentMetrics(pool, days); }

  async overview() {
    return (await pool.query(`SELECT (SELECT count(*)::int FROM app_users) AS users,
      (SELECT count(*)::int FROM app_conversations) AS conversations,(SELECT count(*)::int FROM agent_tasks) AS jobs,
      (SELECT count(*)::int FROM agent_tasks WHERE status IN ('failed','needs_review')) AS "failedJobs",
      (SELECT count(*)::int FROM app_usage) AS events,0 AS "legacyJobs",'postgres' AS storage`)).rows[0];
  }

  async feedback(offset: number) {
    const [count, result] = await Promise.all([
      pool.query('SELECT count(*)::int AS total FROM user_feedback'),
      pool.query(`SELECT f.id,f.content,f.created_at,u.nickname,u.phone FROM user_feedback f JOIN app_users u ON u.id=f.owner_id
        ORDER BY f.created_at DESC,f.id LIMIT 20 OFFSET $1`, [offset]),
    ]);
    return { feedback: result.rows, total: count.rows[0].total };
  }

  async users(pattern: string, offset: number) {
    const total = (await pool.query('SELECT count(*)::int AS n FROM app_users WHERE phone ILIKE $1 OR nickname ILIKE $1', [pattern])).rows[0].n;
    const users = (await pool.query(`SELECT u.id,u.phone,u.nickname,u.role,u.created_at,(SELECT count(*)::int FROM agent_tasks WHERE owner_id=u.id) AS jobs,
      (SELECT max(created_at) FROM app_usage WHERE user_id=u.id) AS "lastUsed" FROM app_users u
      WHERE phone ILIKE $1 OR nickname ILIKE $1 ORDER BY created_at DESC,id LIMIT 20 OFFSET $2`, [pattern, offset])).rows;
    return { users, total };
  }

  async usage(offset: number) {
    const total = (await pool.query('SELECT count(*)::int AS n FROM app_usage')).rows[0].n;
    const events = (await pool.query(`SELECT e.*,u.phone FROM app_usage e LEFT JOIN app_users u ON u.id=e.user_id
      ORDER BY e.id DESC LIMIT 30 OFFSET $1`, [offset])).rows;
    return { events, total };
  }

  async jobs() {
    return (await pool.query(`SELECT t.id,t.kind,t.status,t.owner_id,t.created_at,t.updated_at,t.trace_id,t.input->>'symbol' AS symbol,u.phone
      FROM agent_tasks t JOIN app_users u ON u.id=t.owner_id ORDER BY t.created_at DESC LIMIT 50`)).rows;
  }

  async runtime() {
    const [tasks, indexes, calls, outbox] = await Promise.all([
      pool.query(`SELECT t.id,t.owner_id,t.kind,t.status,t.trace_id,t.attempt_count,t.error,t.created_at,t.updated_at
        FROM agent_tasks t ORDER BY t.created_at DESC LIMIT 100`),
      pool.query(`SELECT b.id,b.title,b.owner_id,b.active_version,v.id AS version_id,v.number,v.status,v.error,v.retrieval_method,
        v.tokenizer_version,(SELECT count(*)::int FROM knowledge_chunks WHERE version_id=v.id) AS chunks FROM knowledge_bases b
        JOIN knowledge_versions v ON v.base_id=b.id ORDER BY v.created_at DESC LIMIT 100`),
      pool.query('SELECT kind,model,status,count(*)::int AS calls,count(usage)::int AS calls_with_usage FROM model_calls GROUP BY kind,model,status'),
      pool.query('SELECT count(*)::int AS pending,min(created_at) AS oldest FROM task_outbox WHERE sent_at IS NULL'),
    ]);
    const counts = (await pool.query('SELECT kind,status,count(*)::int AS count FROM agent_tasks GROUP BY kind,status')).rows;
    return { tasks: tasks.rows, indexes: indexes.rows, modelCalls: calls.rows, outbox: outbox.rows[0], counts };
  }

  async task(id: string): Promise<{ id: string } | undefined> {
    return (await pool.query('SELECT * FROM agent_tasks WHERE id=$1', [id])).rows[0];
  }

  async audit(userId: string) {
    await pool.query("INSERT INTO app_usage(user_id,action,status,duration_ms) VALUES($1,'inspect_task',200,0)", [userId]);
  }

  async details(id: string) {
    const [attempts, calls, retrieval, outbox] = await Promise.all(
      ['task_attempts','model_calls','retrieval_runs','task_outbox'].map(table => pool.query(`SELECT * FROM ${table} WHERE task_id=$1`, [id])));
    return { attempts: attempts.rows, calls: calls.rows, retrieval: retrieval.rows, outbox: outbox.rows };
  }
}
