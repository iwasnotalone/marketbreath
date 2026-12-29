import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Exercises the runtime wiring of the operations controllers through the full
// AppModule: admin and daily-picks register on both stacks, billing and
// feedback only on PostgreSQL. Each stack boots in a fresh process because
// `enabled` is read once at import time.
const stack = process.env.OPS_TEST_STACK;
if (!stack) {
  for (const mode of ['sqlite', 'postgres']) {
    test(`operations wiring: ${mode}`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'ops-http-'));
      try {
        const env = { ...process.env, DATA_DIR: directory, AGENT_STACK: mode, OPS_TEST_STACK: mode };
        delete env.NODE_TEST_CONTEXT;
        const result = spawnSync(process.execPath, [import.meta.filename], { env, encoding: 'utf8', timeout: 30000 });
        assert.equal(result.status, 0, result.stdout + result.stderr);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
} else test(`operations HTTP: ${stack}`, async t => {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../../../app.module.ts');
  const { ExpressAdapter } = await import('@nestjs/platform-express');
  let failures = 0;
  class Adapter extends ExpressAdapter {
    setNotFoundHandler(...args) {
      if (stack === 'postgres') this.getInstance().use((error, req, res, next) => {
        failures++;
        return platform.errors(error, req, res, next);
      });
      return super.setNotFoundHandler(...args);
    }
  }
  const platform = stack === 'postgres' ? await import('../../../platform/bootstrap.mjs') : null;
  const app = await NestFactory.create(AppModule, new Adapter(), { logger: false, abortOnError: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const get = (path, cookie) => fetch(base + path, cookie ? { headers: { cookie } } : undefined);
  const post = (path, body, cookie) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

  // Breadth stays public regardless of stack.
  assert.equal((await get('/api/health')).status, 200);

  // Admin and daily-picks register on both stacks and require authentication.
  assert.equal((await get('/api/daily-picks')).status, 401, 'daily-picks requires auth');
  assert.equal((await get('/api/admin/overview')).status, 401, 'admin requires auth');

  // Billing and feedback are PostgreSQL-only; absent routes fall through to 404.
  const credits = await get('/api/credits');
  const feedback = await post('/api/feedback', { content: 'wiring probe' });
  if (stack === 'postgres') {
    assert.equal(credits.status, 401, 'billing registered on postgres');
    assert.equal(feedback.status, 401, 'feedback registered on postgres');
    const { pool } = await import('../../../platform/db.mjs');
    t.mock.method(pool, 'query', async () => { throw Error('session unavailable'); });
    const headers = { cookie: 'stock_session=' + 'a'.repeat(64), 'content-type': 'application/json', 'X-App-Request': 'stock-web' };
    for (const suffix of ['', '/scan', '/now']) {
      const response = await fetch(base + '/api/daily-picks' + suffix, suffix ? { headers, method:'POST', body:'{}' } : { headers });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {error:'服务暂不可用，请查看服务日志'});
    }
    assert.equal(failures, 3);
  } else {
    assert.equal(credits.status, 404, 'billing absent on sqlite');
    assert.equal(feedback.status, 404, 'feedback absent on sqlite');
  }
});
