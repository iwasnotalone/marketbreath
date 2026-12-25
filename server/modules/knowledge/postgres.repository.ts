import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pool } from '../../platform/db.mjs';
import { store } from '../../platform/store.mjs';
import { AppError } from '../../platform/config.mjs';
import type { KnowledgeRepository, Rule } from './knowledge.service.ts';

const dataDir = process.env.DATA_DIR || path.resolve('data');
export class PostgresRepository implements KnowledgeRepository {
  readonly indexed = true;
  async list(owner: string) {
    return (await pool.query(`SELECT b.*,v.number AS active_number,l.number AS latest_number,
      l.status AS latest_status,l.error AS latest_error,
      (SELECT count(*)::int FROM knowledge_chunks c WHERE c.version_id=b.active_version) AS chunks
      FROM knowledge_bases b LEFT JOIN knowledge_versions v ON v.id=b.active_version
      LEFT JOIN knowledge_versions l ON l.id=b.latest_version
      WHERE b.owner_id=$1 AND b.deleted_at IS NULL ORDER BY b.created_at DESC`, [owner])).rows;
  }
  private async owned(owner: string, id: string) {
    return (await pool.query('SELECT * FROM knowledge_bases WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL', [id, owner])).rows[0];
  }
  async detail(owner: string, id: string) {
    const base = await this.owned(owner, id);
    if (!base) return null;
    const versions = (await pool.query('SELECT * FROM knowledge_versions WHERE base_id=$1 ORDER BY number DESC', [id])).rows;
    return {base, versions};
  }
  change(owner: string, id: string, enabled: boolean | null) {
    return store.changeKnowledge(owner, id, {enabled: enabled ?? false, remove: enabled === null});
  }
  async save(owner: string, body: Rule, trace?: string) {
    if (body.baseId && !await this.owned(owner, body.baseId)) throw new AppError('知识库不存在', 404);
    let fileRef = null;
    if (body.filename) {
      fileRef = path.join('documents', owner, randomUUID() + path.extname(body.filename).toLowerCase());
      const absolute = path.join(dataDir, fileRef);
      await mkdir(path.dirname(absolute), {recursive: true});
      await writeFile(absolute, body.content, {encoding: 'utf8', flag: 'wx'});
    }
    // Store locks the base and commits version, index job and outbox together.
    // JS inference narrows fileRef to its default (null).
    type Save = (owner: string, input: Rule & {baseId: string | undefined; fileRef: string | null}, trace?: string) => ReturnType<typeof store.saveKnowledge>;
    return (store.saveKnowledge as Save)(owner, {...body, baseId: body.baseId, fileRef}, trace);
  }
}
