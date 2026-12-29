import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Separate processes isolate the stack flag, SQLite handles and Nest module cache.
if (process.argv[2] !== '--memory-child') {
  test('memory belongs to AppModule, not the platform router', () => {
    const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(source('./app.module.ts'), /imports:[^\]]*MemoryModule/);
    assert.doesNotMatch(source('./modules/research/pg.controller.ts'), /registerMemory|registerRecall/);
    for (const file of ['./platform/pipeline.mjs', './modules/research/context.repository.ts']) {
      assert.doesNotMatch(source(file), /(?:research-memory|recall)\.mjs/);
    }
  });
  for (const mode of ['postgres', 'sqlite']) test(`AppModule memory and recall HTTP: ${mode}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-http-'));
    try {
      const child = spawnSync(process.execPath, [import.meta.filename, '--memory-child'], {
        env: { AGENT_STACK: mode, NODE_ENV: 'test', DATA_DIR: dir, DAILY_PICKS_DB: join(dir, 'picks.sqlite'), DOTENV_CONFIG_PATH: join(dir, 'unused') },
        encoding: 'utf8', timeout: 60000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stdout + child.stderr);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
} else {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('./app.module.ts');
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl() + '/api/research/';
    const postgres = process.env.AGENT_STACK === 'postgres';
    const headers = { 'Content-Type': 'application/json', 'X-App-Request': 'stock-web' };
    async function request(path, method, status, body, extra) {
      const res = await fetch(url + path, { method, headers: {...headers, ...extra}, body: JSON.stringify(body) });
      assert.equal(res.status, status, `${method} ${path}: ${res.status} expected ${status}`);
      if (status === 200) assert.equal(res.headers.get('cache-control'), 'no-store');
      return res.json();
    }
    for (const path of ['memory', 'recall', 'recall/' + randomUUID()]) {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        if (method === 'GET' && path.includes('/')) continue;
        await request(path, method, postgres ? 401 : 404, method === 'GET' ? undefined : {});
      }
    }
    if (postgres) await exercise(request);
  } finally { await app.close(); }
}

async function exercise(request) {
  const { default: pg } = await import('pg');
  const { PGlite } = await import('@electric-sql/pglite');
  const { createPgConfig } = await import('@electric-sql/pglite/node-postgres');
  const { pool, migrate } = await import('./platform/db.mjs');
  const lite = new PGlite();
  await lite.waitReady;
  const db = new pg.Pool({...createPgConfig(lite), max: 1});
  pool.query = db.query.bind(db);
  pool.connect = db.connect.bind(db);
  try {
    await migrate(db);
    const owner = randomUUID(), other = randomUUID(), id = randomUUID();
    const token = randomBytes(32).toString('hex');
    const session = { cookie: 'stock_session=' + token };
    await db.query("INSERT INTO app_users(id,phone,nickname) VALUES($1,'1','Alice'),($2,'2','Bob')", [owner, other]);
    await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [createHash('sha256').update(token).digest('hex'), owner]);
    await request('memory', 'PUT', 403, {text:'blocked'}, {...session, Origin:'https://invalid.example'});
    await request('recall', 'PUT', 403, {enabled:true}, {...session, 'X-App-Request':''});
    const api = (path, method = 'GET', body, status = 200) => request(path, method, status, body, session);
    assert.deepEqual(await api('memory'), {text:'', updatedAt:null});
    const text = '😀'.repeat(500);
    assert.equal((await api('memory', 'PUT', {text:' '+text, ownerId:other})).text, text);
    assert.equal((await api('memory')).text, text);
    assert.deepEqual(await api('memory', 'PUT', {text:'\ud800'}, 400), {error:'长期记忆须为 1–500 字'});
    assert.deepEqual(await api('memory', 'DELETE', {}), {text:'', updatedAt:null});
    assert.deepEqual(await api('recall', 'PUT', {enabled:true}), {enabled:true, items:[]});
    await db.query("INSERT INTO recall_items(id,owner_id,slot,kind,body,expires_at) VALUES($1,$2,'style','preference','brief',now()+interval '1 day')", [id,other]);
    const barrier = async () => (await db.query('SELECT updated_at::text FROM recall_settings WHERE owner_id=$1', [owner])).rows[0].updated_at;
    const before = await barrier();
    await api('recall/'+id, 'DELETE', {}, 404);
    assert.equal(await barrier(), before);
    assert.deepEqual((await api('recall')).items, []);
    await db.query('UPDATE recall_items SET owner_id=$1 WHERE id=$2', [owner,id]);
    assert.equal((await api('recall/'+id, 'PUT', {text:' 详细 '})).items[0].text, '详细');
    assert.deepEqual(await api('recall/'+id, 'DELETE', {}), {enabled:true, items:[]});
    assert.deepEqual(await api('recall', 'DELETE', {}), {enabled:true, items:[]});
  } finally { await db.end(); await lite.close(); }
}
