import { randomUUID } from 'node:crypto';
import { pool } from '../../platform/db.mjs';

export interface Client {
  query<Row = Record<string, unknown>>(sql: string, args?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}
const db: Client = pool;

export class BillingRepository {
  async overview(owner: string | null, page: number) {
    const [users, records, totals, count] = await Promise.all([
      db.query('SELECT u.id,u.phone,u.nickname,a.daily_credits,a.bonus_credits,a.disabled FROM app_users u LEFT JOIN ai_accounts a ON a.owner_id=u.id ORDER BY u.created_at DESC'),
      db.query(`SELECT b.*,u.phone,u.nickname,(SELECT json_agg(c ORDER BY c.created_at) FROM ai_charges c WHERE c.budget_id=b.id) AS calls FROM ai_budgets b JOIN app_users u ON u.id=b.owner_id WHERE ($1::uuid IS NULL OR b.owner_id=$1) ORDER BY b.created_at DESC,b.id LIMIT 20 OFFSET $2`, [owner, (page-1)*20]),
      db.query("SELECT coalesce(sum(cost_micros),0) AS cost_micros,coalesce(sum(CASE WHEN status IN ('reserved','review') THEN greatest(reserved_micros,cost_micros) ELSE 0 END),0) AS held_micros,count(*) FILTER(WHERE status='review')::int AS pending_review FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date OR status IN ('reserved','review')"),
      db.query<{n: number}>('SELECT count(*)::int AS n FROM ai_budgets WHERE ($1::uuid IS NULL OR owner_id=$1)', [owner]),
    ]);
    return { users: users.rows, records: records.rows, total: count.rows[0].n, totals: totals.rows[0] };
  }

  async settings(c: Client, admin: string, before: unknown, config: unknown) {
    await c.query('UPDATE ai_settings SET config=$1,updated_at=now() WHERE id=1', [config]);
    await c.query('INSERT INTO ai_admin_audit(id,admin_id,action,detail) VALUES($1,$2,$3,$4)', [randomUUID(), admin, 'settings', {before, after: config}]);
  }

  async userExists(c: Client, id: string) {
    return (await c.query('SELECT 1 FROM app_users WHERE id=$1', [id])).rowCount;
  }

  quota(c: Client, id: string, change: {dailyCredits: number | null; disabled: boolean; addCredits: number}) {
    return c.query('UPDATE ai_accounts SET daily_credits=$2,disabled=$3,bonus_credits=bonus_credits+$4 WHERE owner_id=$1', [id, change.dailyCredits, change.disabled, change.addCredits]);
  }

  audit(c: Client, admin: string, owner: string, action: 'quota' | 'reconcile', detail: unknown) {
    return c.query('INSERT INTO ai_admin_audit(id,admin_id,owner_id,action,detail) VALUES($1,$2,$3,$4,$5)', [randomUUID(), admin, owner, action, detail]);
  }

  async budget(c: Client, id: string) {
    return (await c.query<{status: string; owner_id: string}>('SELECT * FROM ai_budgets WHERE id=$1', [id])).rows[0];
  }

  async confirmedCost(c: Client, id: string) {
    return Number((await c.query<{n: string | number}>("SELECT coalesce(sum(cost_micros),0) AS n FROM ai_charges WHERE budget_id=$1 AND status='completed'", [id])).rows[0].n);
  }

  async pending(c: Client, id: string) {
    return (await c.query<{id: string}>("SELECT id FROM ai_charges WHERE budget_id=$1 AND status IN ('unknown','started') ORDER BY created_at", [id])).rows;
  }

  complete(c: Client, id: string, micros: number) {
    return c.query("UPDATE ai_charges SET status='completed',cost_micros=$2,finished_at=now() WHERE id=$1", [id, micros]);
  }
}
