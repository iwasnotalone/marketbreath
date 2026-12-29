import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { createPgConfig } from '@electric-sql/pglite/node-postgres';

process.env.AGENT_STACK = 'postgres';
process.env.DOTENV_CONFIG_PATH = 'unused';
const { ResearchModule } = await import('../research.module.ts');
const { PgResearchRepository } = await import('../pg.repository.mjs');
const { pool, migrate } = await import('../../../platform/db.mjs');

test('PG Nest research: readiness, guards, writes and SSE', { timeout: 60000 }, async t => {
  const lite = new PGlite();
  await lite.waitReady;
  const db = new pg.Pool({ ...createPgConfig(lite), max: 1 });
  t.after(async () => { await db.end(); await lite.close(); });
  await migrate(db);
  t.mock.method(pool, 'query', db.query.bind(db));
  t.mock.method(pool, 'connect', db.connect.bind(db));
  const owner = randomUUID(), id = randomUUID(), token = randomBytes(32).toString('hex');
  await db.query("INSERT INTO app_users(id,phone,nickname) VALUES($1,'1','Owner')", [owner]);
  await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [createHash('sha256').update(token).digest('hex'), owner]);
  await db.query(`INSERT INTO agent_tasks(id,owner_id,kind,status,input,trace_id,idempotency_key)
    VALUES($1,$2,'analysis','completed','{}','events','events')`, [id, owner]);
  const app = await NestFactory.create(ResearchModule, { logger: false, abortOnError: false });
  t.after(() => app.close());
  const repo = app.get(PgResearchRepository);
  const reads = [];
  repo.cache = async () => ({ ping: async () => 'PONG', xRange: async (key, from) => {
    reads.push([key, from]);
    return [{ id: '2-0', message: { data: '{"type":"token"}' } }];
  } });
  const limits = [];
  repo.limit = async (...args) => { limits.push(args); return false; };
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl() + '/api';
  const headers = { Cookie: 'stock_session=' + token, 'X-App-Request': 'stock-web' };
  const url = base + '/research';
  const post = { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' };
  const ready = await fetch(base + '/ready');
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: 'ready', postgres: 'fulfilled', redis: 'fulfilled' });
  assert.equal((await fetch(url + '/stats')).status, 401);
  assert.equal((await fetch(url + '/chat', { method: 'POST' })).status, 403);
  for (const path of ['/chat', '/analysis', `/jobs/${id}/retry`, `/jobs/${id}/delete`, `/jobs/${id}/cancel`]) {
    assert.equal((await fetch(url + path, post)).status, 429);
  }
  assert.deepEqual(limits, Array(5).fill(['write:' + owner, 30, 60]));
  repo.limit = async () => true;
  assert.equal((await fetch(url + '/chat', post)).status, 400);
  assert.equal((await fetch(url + `/jobs/${id}/retry`, post)).status, 409);
  assert.equal((await (await fetch(url + '/stats', { headers })).json()).analysis, 1);
  const events = () => fetch(url + `/jobs/${id}/events`, { headers: { ...headers, 'Last-Event-ID': '1-0' } });
  const stream = await events();
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  assert.match(await stream.text(), /snapshot.*\n\nid: 2-0\ndata: .*token.*\n\ndata: .*completed/);
  assert.deepEqual(reads, [['events:' + id, '-'], ['events:' + id, '(0-0']]);
  repo.cache = async () => { throw Error('offline'); };
  const down = await fetch(base + '/ready');
  assert.equal(down.status, 503);
  assert.deepEqual(await down.json(), { status: 'unavailable', postgres: 'fulfilled', redis: 'rejected' });
  assert.match(await (await events()).text(), /流式服务暂不可用.*\n\ndata: .*completed/);
  await db.query('UPDATE agent_tasks SET deleted_at=now() WHERE id=$1', [id]);
  assert.equal((await events()).status, 404);
});
