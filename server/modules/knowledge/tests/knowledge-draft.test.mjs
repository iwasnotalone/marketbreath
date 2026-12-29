import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NestFactory } from '@nestjs/core';

test('StrategyModule handles authenticated knowledge drafts without mounting legacy routers', async t => {
  process.env.AGENT_STACK = 'sqlite';
  const dir = process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'draft-'));
  const { StrategyModule } = await import('../../strategy/strategy.module.ts');
  const { authDb } = await import('../../auth/sqlite-session.repository.ts');
  const db = new DatabaseSync(join(dir, 'research.sqlite'));
  const app = await NestFactory.create(StrategyModule, { logger: false, abortOnError: false });
  t.after(async () => {
    await app.close(); db.close(); authDb.close(); rmSync(dir, { recursive: true });
  });
  const token = 'a'.repeat(64);
  authDb.exec("INSERT INTO users(id,username,nickname,password,created_at) VALUES('u','u','u','unused','now')");
  authDb.prepare("INSERT INTO sessions VALUES(?,'u',?)").run(createHash('sha256').update(token).digest('hex'), Date.now()+60000);
  db.exec(`CREATE TABLE conversations(id,owner_id,title);
    CREATE TABLE jobs(owner_id,input,result,error,status,created_at)`);
  await app.listen(0, '127.0.0.1');
  const url = `${await app.getUrl()}/api/knowledge/draft`;
  const conversationId = randomUUID();
  const body = { conversationId, mode: 'full' };
  async function post(data = body, headers = {}) {
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(data), headers: {
      'content-type': 'application/json', cookie: `stock_session=${token}`, 'x-app-request': 'stock-web', ...headers,
    }});
    return [response.status, await response.json()];
  }
  assert.equal((await post(body, {cookie: '', 'x-app-request': ''}))[0], 401);
  assert.equal((await post(body, {'x-app-request': ''}))[0], 403);
  assert.deepEqual(await post({}), [400, {error: '对话或保存方式无效'}]);
  db.prepare("INSERT INTO conversations VALUES(?,'other','研究')").run(conversationId);
  const add = db.prepare('INSERT INTO jobs VALUES(?,?,?,NULL,?,?)');
  add.run('u', JSON.stringify({conversationId, question:'问题'}), JSON.stringify({narrative:'回答'}), 'running', 1);
  assert.equal((await post())[0], 404);
  db.exec("UPDATE conversations SET owner_id='u'");
  assert.equal((await post())[0], 409);
  db.exec("UPDATE jobs SET status='completed'");
  add.run('other', JSON.stringify({conversationId}), null, 'running', 2);
  assert.deepEqual(await post(), [200, {title:'研究 · 完整对话', content:'## 第 1 轮\n\n### 我的提问\n问题\n\n### 分析回复\n回答'}]);
  const { KnowledgeDraftService } = await import('../draft.service.ts');
  const service = app.get(KnowledgeDraftService);
  const summary = {...body, mode:'summary'};
  let release;
  const started = Promise.withResolvers();
  const answer = t.mock.method(service, 'answer', () => new Promise(resolve => { release = resolve; started.resolve(); }));
  const pending = post(summary);
  await Promise.race([started.promise, pending.then(() => assert.fail('summary skipped billing'))]);
  assert.deepEqual(await post(summary), [409, {error:'正在提炼，请稍候'}]);
  release({value:'摘要'});
  assert.deepEqual(await pending, [200, {title:'研究 · 核心内容', content:'摘要'}]);
  assert.deepEqual(answer.mock.calls[0].arguments.slice(0,3), ['u','summary','deepseek']);
  answer.mock.mockImplementation(() => { throw Object.assign(new Error('额度不足'), {status:403}); });
  assert.deepEqual(await post(summary), [403, {error:'提炼失败：额度不足'}]);
  answer.mock.mockImplementation(() => { throw new Error('失败'); });
  assert.deepEqual(await post(summary), [502, {error:'提炼失败：失败'}]);
});
