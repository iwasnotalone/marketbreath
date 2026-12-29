import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('standalone SQLite HTTP: controllers, protected routers, audit and SPA', async t => {
  const dir = mkdtempSync(join(tmpdir(), '.runtime-http-'));
  writeFileSync(join(dir, 'index.html'), '<main>app</main>');
  writeFileSync(join(dir, 'asset.txt'), 'asset');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { bootstrap } from './server/main.ts';
    const app = await bootstrap({ host: '127.0.0.1', dist: process.env.DATA_DIR });
    process.send(app.getHttpServer().address().port);
  `], {
    cwd: join(import.meta.dirname, '../..'), windowsHide: true, stdio: ['ignore','ignore','inherit','ipc'],
    env: { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', AGENT_STACK: 'sqlite', PORT: '0',
      DATA_DIR: dir, DOTENV_CONFIG_PATH: join(dir, 'missing.env'), DAILY_PICKS_SCHEDULE: '0' },
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const [port] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(20000) }),
    closed.then(([code]) => { throw Error(`Server exited before listening: ${code}`); }),
  ]);
  const get = (path, options) => fetch(`http://127.0.0.1:${port}${path}`, options);
  const post = (path, body = '{}', origin = `http://127.0.0.1:${port}`) => get(path, {
    method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-App-Request': 'stock-web', origin },
  });
  const health = await get('/api/health');
  assert.equal(health.headers.has('x-powered-by'), false);
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal((await get('/api/breadth?days=bad')).status, 400);
  assert.deepEqual(await (await get('/api/auth/me')).json(), { user: null });
  for (const route of ['/api/daily-picks', '/api/strategies']) assert.equal((await get(route)).status, 401);
  for (const route of ['/api/research/reverse-study', '/api/research/shape-pool']) {
    assert.equal((await post(route, '{}', 'https://external.invalid')).status, 403);
    assert.equal((await post(route)).status, 401);
    assert.deepEqual(await (await post(route, '{')).json(), { error: '请求内容不是有效的 JSON' });
    assert.equal((await post(route, ' '.repeat(512 * 1024) + '{}')).status, 413);
  }
  assert.equal((await post('/api/auth/profile')).status, 401);
  const missing = await get('/api/unknown');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: '接口不存在' });
  assert.equal(await (await get('/asset.txt')).text(), 'asset');
  assert.equal(await (await get('/deep/link')).text(), '<main>app</main>');
  const db = new DatabaseSync(join(dir, 'auth.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM usage_events WHERE action='profile' AND status=401").get().n, 1);
  } finally { db.close(); }
});
