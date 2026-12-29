import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Stack selection is cached on import. Keep even open SQLite handles in the child.
if (process.argv[2] !== '--knowledge-child') {
  for (const mode of ['sqlite', 'postgres']) test(`AppModule knowledge HTTP: ${mode}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'knowledge-http-'));
    try {
      const env = { AGENT_STACK: mode, DATA_DIR: dir, DAILY_PICKS_DB: join(dir, 'picks.sqlite'), NODE_ENV: 'test' };
      const child = spawnSync(process.execPath, [import.meta.filename, '--knowledge-child'], {
        env, encoding: 'utf8', timeout: 30000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stdout + child.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
} else {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../../../app.module.ts');
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl() + '/api/knowledge';
    const headers = { 'content-type': 'application/json', 'x-app-request': 'stock-web' };
    async function request(path, status, body) {
      const response = await fetch(url + path, {
        headers, method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
      });
      assert.equal(response.status, status, `${response.url}: ${response.status}`);
      return response.json();
    }
    for (const [path, body] of [[''], ['/draft', {}], ['', {}], ['/id'], ['/id/state', {}], ['/id/delete', {}]]) {
      assert.equal((await request(path, 401, body)).code, 'UNAUTHORIZED');
    }

    const owner = randomUUID();
    const token = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(token).digest('hex');
    const postgres = process.env.AGENT_STACK === 'postgres';
    if (postgres) {
      // Exercise the real auth middleware and repositories without a running database.
      const { pool } = await import('../../../platform/db.mjs');
      pool.query = async (sql, params) => {
        if (sql.includes('app_sessions')) {
          assert.deepEqual(params, [hash]);
          return { rows: [{ id: owner, role: 'user' }] };
        }
        assert.match(sql, /FROM knowledge_bases/);
        assert.deepEqual(params, [owner]);
        return { rows: [] };
      };
    } else {
      const { authDb } = await import('../../auth/sqlite-session.repository.ts');
      authDb.prepare('INSERT INTO users(id,username,nickname,password,created_at) VALUES(?,?,?,?,?)')
        .run(owner, 'alice', 'Alice', 'unused', new Date().toISOString());
      authDb.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash, owner, Date.now() + 60000);
    }
    headers.cookie = 'stock_session=' + token;
    assert.deepEqual(await request('', 200), { bases: [] });
    const note = { title: 'Rule', content: 'Exit' };
    assert.deepEqual(await request('/draft', 400, note), { error: '对话或保存方式无效' });
    if (!postgres) {
      const { baseId, task } = await request('', 201, note);
      assert.equal(task, null);
      const path = '/' + baseId;
      assert.equal((await request(path, 200)).versions[0].content, note.content);
      await request(path + '/state', 200, { enabled: false });
      assert.equal((await request('', 200)).bases[0].enabled, false);
      await request(path + '/delete', 200, {});
      await request(path, 404);
    }
  } finally {
    await app.close();
  }
}
