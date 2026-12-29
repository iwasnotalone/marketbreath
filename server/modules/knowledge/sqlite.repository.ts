import { randomUUID } from 'node:crypto';
import { authDb as db } from '../auth/sqlite-session.repository.ts';
import { AppError } from '../../platform/config.mjs';
import type { KnowledgeRepository, Rule } from './knowledge.service.ts';

export class SqliteRepository implements KnowledgeRepository {
  readonly indexed = false;
  constructor() {
    db.exec(`CREATE TABLE IF NOT EXISTS rule_bases (
      id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,
      latest_version TEXT,created_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS rule_versions (
      id TEXT PRIMARY KEY,base_id TEXT NOT NULL REFERENCES rule_bases(id),number INTEGER NOT NULL,
      content TEXT NOT NULL,constraints_json TEXT NOT NULL,filename TEXT,created_at TEXT NOT NULL,
      UNIQUE(base_id,number)
    ); CREATE INDEX IF NOT EXISTS rule_bases_owner ON rule_bases(owner_id);`);
    const columns = db.prepare('PRAGMA table_info(rule_bases)').all().map(c => c.name);
    if (!columns.includes('enabled')) db.exec('ALTER TABLE rule_bases ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
    if (!columns.includes('deleted_at')) db.exec('ALTER TABLE rule_bases ADD COLUMN deleted_at TEXT');
  }
  list(owner: string) {
    return db.prepare(`SELECT b.*,NULL AS active_version,NULL AS active_number,v.number AS latest_number,
      'unindexed' AS latest_status,NULL AS latest_error,0 AS chunks FROM rule_bases b
      JOIN rule_versions v ON v.id=b.latest_version WHERE b.owner_id=? AND b.deleted_at IS NULL
      ORDER BY b.created_at DESC,b.id`).all(owner).map(b => ({...b, enabled: Boolean(b.enabled)}));
  }
  private owned(owner: string, id: string) {
    return db.prepare('SELECT * FROM rule_bases WHERE id=? AND owner_id=? AND deleted_at IS NULL').get(id, owner);
  }
  detail(owner: string, id: string) {
    const base = this.owned(owner, id);
    if (!base) return null;
    const versions = db.prepare('SELECT * FROM rule_versions WHERE base_id=? ORDER BY number DESC').all(id)
      .map(({constraints_json, ...v}) => ({...v, constraints: JSON.parse(String(constraints_json)),
        status: 'unindexed', retrieval_method: 'keyword', tokenizer_version: null, error: null}));
    return {base: {...base, active_version: null}, versions};
  }
  change(owner: string, id: string, enabled: boolean | null) {
    const result = enabled === null
      ? db.prepare('UPDATE rule_bases SET enabled=0,deleted_at=? WHERE id=? AND owner_id=? AND deleted_at IS NULL').run(new Date().toISOString(), id, owner)
      : db.prepare('UPDATE rule_bases SET enabled=? WHERE id=? AND owner_id=? AND deleted_at IS NULL').run(Number(enabled), id, owner);
    if (!result.changes) throw new AppError('规则方案不存在', 404);
    return {ok: true};
  }
  save(owner: string, body: Rule) {
    const baseId = body.baseId || randomUUID(), versionId = randomUUID(), now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (body.baseId) {
        if (!this.owned(owner, baseId)) throw new AppError('规则方案不存在', 404);
      } else {
        db.prepare('INSERT INTO rule_bases(id,owner_id,title,created_at) VALUES(?,?,?,?)').run(baseId, owner, body.title, now);
      }
      const number = Number(db.prepare('SELECT coalesce(max(number),0)+1 AS n FROM rule_versions WHERE base_id=?').get(baseId)!.n);
      db.prepare('INSERT INTO rule_versions VALUES(?,?,?,?,?,?,?)').run(versionId, baseId, number, body.content, JSON.stringify(body.constraints), body.filename || null, now);
      db.prepare('UPDATE rule_bases SET title=?,latest_version=? WHERE id=?').run(body.title, versionId, baseId);
      db.exec('COMMIT');
      return {baseId, versionId, number, task: null};
    } catch (error) {
      db.exec('ROLLBACK');
      if (error instanceof AppError) throw error;
      throw new AppError('保存失败，请重试', 500);
    }
  }
}
