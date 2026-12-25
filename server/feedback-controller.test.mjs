import test from 'node:test';
import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import { pool } from './platform/db.mjs';
import { redis } from './platform/redis.mjs';

test('POST /api/feedback authenticates, validates and limits before inserting for the session owner', async t => {
  const { FeedbackModule } = await import('./modules/feedback/feedback.controller.ts');
  const writes = [], limits = [];
  let count = 1, failure;
  t.mock.method(pool, 'query', async (sql, values) => {
    if (sql.includes('app_sessions')) return { rows: [{ id: 'owner', phone: '13800000000' }] };
    writes.push([sql, values]);
    if (failure) throw failure;
    return { rows: [{ id: values[0], content: values[2], created_at: 'now' }] };
  });
  t.mock.getter(redis, 'isOpen', () => true);
  t.mock.getter(redis, 'isReady', () => true);
  t.mock.method(redis, 'withAbortSignal', () => ({ eval: async (_, options) => {
    limits.push(options);
    return count;
  } }));
  const app = await NestFactory.create(FeedbackModule, { logger: false, abortOnError: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl() + '/api/feedback';
  const headers = { 'content-type': 'application/json' };
  async function post(content, status, expected) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ content, owner_id: 'other' }) });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    if (status !== 401) assert.equal(response.headers.get('cache-control'), 'no-store');
    if (expected) assert.deepEqual(body, expected);
    return body;
  }
  await post('ok', 401, { error: '请先登录', code: 'UNAUTHORIZED' });
  headers.cookie = 'stock_session=' + 'a'.repeat(64);
  await post('ok', 403, { error: '请求验证失败' });
  headers['x-app-request'] = 'stock-web';
  headers.origin = 'https://other.invalid';
  await post('ok', 403, { error: '不接受跨站请求' });
  headers.origin = new URL(url).origin;
  await post(' ', 400, { error: '请填写反馈内容' });
  await post('a'.repeat(2001), 400, { error: '反馈内容最多 2000 字' });
  assert.equal(limits.length, 0);
  count = 6;
  await post('ok', 429, { error: '反馈提交较频繁，请稍后再试' });
  assert.equal(writes.length, 0);
  assert.deepEqual(limits, [{ keys: ['limit:feedback:owner'], arguments: ['600'] }]);
  count = 5;
  const result = await post(' ok ', 201);
  assert.match(result.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(result, { id: result.id, content: 'ok', created_at: 'now' });
  assert.match(writes[0][0], /INSERT INTO user_feedback/);
  assert.deepEqual(writes[0][1], [result.id, 'owner', 'ok']);
  failure = Error('private');
  await post('ok', 503, { error: '服务暂不可用，请查看服务日志' });
  failure.code = '23505';
  await post('ok', 409, { error: '记录已存在，或当前会话仍有任务在执行' });
});
