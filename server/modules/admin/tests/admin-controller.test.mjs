import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { NestFactory } from '@nestjs/core';

const stack = process.env.ADMIN_TEST_STACK;
if (!stack) {
  for (const mode of ['sqlite', 'postgres']) test(`Nest admin HTTP: ${mode}`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'admin-http-'));
    try {
      const env = { ...process.env, DATA_DIR: directory, AGENT_STACK: mode, ADMIN_TEST_STACK: mode };
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync(process.execPath, [import.meta.filename], { env, encoding: 'utf8', timeout: 30000 });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
} else test(stack, async t => {
  const { AdminModule } = await import('../admin.controller.ts');
  const token = 'a'.repeat(64);
  const hash = createHash('sha256').update(token).digest('hex');
  const id = 'abbabc12-3456-4789-9123-123456789abc';
  let promote, audited, fail = false;
  if (stack === 'sqlite') {
    const { authDb } = await import('../../auth/sqlite-session.repository.ts');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(process.env.DATA_DIR, 'research.sqlite'));
    db.exec(`CREATE TABLE conversations(owner_id); CREATE TABLE jobs(id,kind,status,owner_id,created_at,updated_at,input);
      INSERT INTO jobs VALUES(1,'analysis','failed','me',1,2,'{"symbol":"abc"}'),(2,'legacy','failed',NULL,1,2,'{}')`);
    db.close();
    authDb.exec(`INSERT INTO users(id,username,nickname,password,created_at,phone) VALUES('me','test','Alice','hidden','now','123')`);
    authDb.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash,'me',Date.now()+60000);
    promote = () => authDb.exec("UPDATE users SET role='admin'");
  } else {
    const { pool } = await import('../../../platform/db.mjs');
    let role = 'user';
    promote = () => { role = 'admin'; };
    t.mock.method(pool, 'query', async (sql, values) => {
      if (sql.includes('app_sessions') && fail === 'session') throw Error('private');
      if (sql.includes('app_sessions')) return { rows: values[0] === hash ? [{ id:'me', role }] : [] };
      if (fail) throw Error('private');
      if (sql.includes('inspect_task')) audited = values[0];
      if (sql.includes('FROM agent_tasks WHERE id=')) return { rows: values[0] === id ? [{id}] : [] };
      return { rows: [] };
    });
  }
  const app = await NestFactory.create(AdminModule, {logger:false, abortOnError:false});
  t.after(() => app.close());
  await app.listen(0,'127.0.0.1');
  const base = await app.getUrl();
  const get = (path, logged=true) => fetch(`${base}/api/admin/${path}`, { headers: logged ? {cookie:`stock_session=${token}`} : {} });
  const guest = await get('overview',false);
  assert.equal(guest.status,401);
  assert.deepEqual(await guest.json(),{error:'请先登录',code:'UNAUTHORIZED'});
  assert.equal((await get('jobs')).status,403);
  promote();
  if (stack === 'sqlite') {
    const response = await get('overview');
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{users:1,conversations:0,jobs:1,failedJobs:1,events:0,legacyJobs:1});
    const users = await (await get('users?page=-1&search=Ali')).json();
    assert.equal(users.page,1); assert.equal(users.users[0].jobs,1); assert.ok(!('password' in users.users[0]));
    assert.deepEqual(await (await get('usage?page=999999')).json(),{events:[],total:0,page:100000});
    assert.deepEqual((await (await get('jobs')).json()).jobs.map(j=>j.symbol),['abc']);
    assert.equal((await get('runtime')).status,404);
  } else {
    assert.ok(!existsSync(join(process.env.DATA_DIR,'auth.sqlite')));
    for (const path of ['agent-effectiveness?days=2','agent-metrics?extra=1','runtime/bad']) assert.equal((await get(path)).status,400);
    assert.equal((await get('runtime/'+id.replace('a','c'))).status,404);
    assert.equal(audited,undefined);
    assert.deepEqual(await (await get('runtime/'+id)).json(),{task:{id},attempts:[],calls:[],retrieval:[],outbox:[]});
    assert.equal(audited,'me');
    fail = 'session';
    assert.equal((await get('overview')).status,503);
    fail = true;
    const error = await get('feedback');
    assert.equal(error.status,503); assert.deepEqual(await error.json(),{error:'服务暂不可用，请查看服务日志'});
  }
});
