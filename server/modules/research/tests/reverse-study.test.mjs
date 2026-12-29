import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runStudy, StudyRunner } from '../study.runner.ts';
import { StudyService, localLimit } from '../study.service.ts';
const createReverseStudy = ({ run = runStudy, rateLimit = localLimit() } = {}) => {
  const runner = new StudyRunner();
  runner.reverse = run;
  const service = new StudyService(runner, rateLimit);
  return (req, res) => service.handle(req, res);
};

const item = {symbol:'000001', date:'2024-02-29'};
const input = {cases:[item], horizon:10, threshold:5};
const sample = {...item, name:'平安银行', source:'测试', endDate:'2024-03-14', returnPct:6, hit:true, features:[1]};
const result = {samples:[sample], controls:[], warnings:[], features:[{label:'涨幅', unit:'%', mean:1, min:1, max:1, hitMean:null, missMean:null}]};

async function client(t, options) {
  const app = express();
  app.use(express.json());
  app.post('/', (req, res, next) => { req.user = {id:req.get('user')}; next(); }, createReverseStudy(options));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  return async (body, user='a') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}`, {method:'POST', headers:{'Content-Type':'application/json', user}, body:JSON.stringify(body)});
    return [res.status, await res.json()];
  };
}

test('rejects the entire invalid batch before invoking Python', async t => {
  let calls = 0;
  const post = await client(t, {run: async body => { calls++; assert.deepEqual(body, input); return result; }});
  for (const changes of [{cases:[]}, {cases:Array(13).fill(item)}, {cases:[item, {...item,date:'2023-02-29'}]},
    {cases:[{...item,symbol:'../123'}]}, {threshold:-1}, {threshold:51}, {threshold:'5'}, {horizon:6}, {horizon:'10'}]) {
    assert.equal((await post({...input,...changes}))[0], 400);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await post(input), [200, result]);
});
test('Python receives UTF-8 JSON and inherited DATA_DIR, business failures return 422', async t => {
  const run = body => runStudy(body, {args:['-c', `import json, os, sys
assert json.load(sys.stdin) == ${JSON.stringify(input)}
assert os.environ.get('DATA_DIR', '') == ${JSON.stringify(process.env.DATA_DIR ?? '')}
print(json.dumps({'error':'缺少行情'}, ensure_ascii=False))`]});
  const post = await client(t, {run});
  assert.deepEqual(await post(input), [422, {error:'缺少行情'}]);
});

test('timeout, bad JSON and incomplete output are 503, not partial success', async t => {
  const scripts = ['import time; time.sleep(5)', `print('broken')`, `print('{}')`];
  const post = await client(t, {run: body => runStudy(body, {args:['-c',scripts.shift()], timeout: scripts.length === 2 ? 100 : 5000})});
  const [status, body] = await post(input);
  assert.equal(status, 503);
  assert.match(body.error, /超时/);
  assert.equal((await post(input))[0], 503);
  assert.equal((await post(input))[0], 503);
});

test('caps concurrent workers, releases slots and rate limits by account', async t => {
  const gate = Promise.withResolvers();
  const release = setTimeout(() => gate.resolve(), 5000);
  t.after(() => clearTimeout(release));
  const started = Promise.withResolvers();
  let count = 0;
  const post = await client(t, {run: async () => { if (++count === 2) started.resolve(); await gate.promise; return result; }});
  const first = post(input);
  const second = post(input, 'b');
  await started.promise;
  try {
    assert.equal((await post(input, 'c'))[0], 503);
  } finally { gate.resolve(); }
  assert.equal((await first)[0], 200);
  assert.equal((await second)[0], 200);
  for (let i=1; i<6; i++) assert.equal((await post(input))[0], 200);
  assert.equal((await post(input))[0], 429);
  assert.equal((await post(input, 'b'))[0], 200);
});

test('both auth stacks reject unsigned and anonymous writes', async t => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'study-auth-'));
  const original = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(() => {
    if (original === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = original;
    rmSync(dir, {recursive:true, force:true});
  });
  for (const module of ['../../auth/sqlite-session.repository.ts', '../../../platform/auth.mjs']) {
    const {protectWrite, requireAuth, authDb} = await import(module);
    const app = express();
    app.post('/', protectWrite, requireAuth, createReverseStudy());
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      const headers = {'Content-Type':'application/json'};
      const post = () => fetch(url, {method:'POST', headers, body:JSON.stringify(input)});
      assert.equal((await post()).status, 403);
      headers['X-App-Request'] = 'stock-web';
      assert.equal((await post()).status, 401);
      headers.Origin = 'https://other.invalid';
      assert.equal((await post()).status, 403);
    } finally {
      server.close();
      authDb?.close();
    }
  }
});
