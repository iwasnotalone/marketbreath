import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { enabled } from '../../platform/config.mjs';
import { createVersionRepository, type VersionRepository } from './version.repository.ts';

const dataDir = () => process.env.DATA_DIR || path.resolve('data');

// Lazy for Postgres (tests mock the platform pool after importing AppModule) but
// eager for SQLite, matching the legacy eager store so the ai_strategy_versions
// schema exists as soon as the module is imported.
let versionRepositoryPromise: Promise<VersionRepository> | null = null;
if (!enabled) {
  versionRepositoryPromise = createVersionRepository({ sqlite: (await import('../auth/sqlite-session.repository.ts')).authDb });
}
export function getVersionRepository(): Promise<VersionRepository> {
  return versionRepositoryPromise ??= (async () => {
    const pg = (await import('../../platform/db.mjs')).pool;
    return createVersionRepository({ pg });
  })();
}

export async function artifactId(id: string, owner: string): Promise<unknown> {
  if (enabled) {
    const { pool } = await import('../../platform/db.mjs');
    const { rows } = await pool.query('SELECT result FROM agent_tasks WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL', [id, owner]);
    return rows[0]?.result?.artifactId;
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dataDir(), 'research.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT result FROM jobs WHERE id=? AND owner_id=?').get(id, owner);
    return row?.result ? JSON.parse(String(row.result))?.artifactId : undefined;
  } finally { db.close(); }
}

export function readBundle(artifact: string) {
  return readFile(path.join(dataDir(), 'ai-runs', artifact, 'backtest.zip'));
}
