import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runShapePool, StudyRunner } from '../study.runner.ts';
import { ShapeService, localLimit } from '../shape.service.ts';
const createShapePool = ({ run = runShapePool, now = Date.now, rateLimit = localLimit(now) } = {}) => {
  const runner = new StudyRunner();
  runner.shape = run;
  const service = new ShapeService(runner, now, rateLimit);
  return (req, res) => service.handle(req, res);
};

const input = {symbol:'603893', days:30, mode:'logic', stage:'any', minTouches:2, maxDrift:15, edge:20, limit:20};
const dates = Array.from({length:30}, (_,i) => new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10));
const reference = {symbol:input.symbol, name:'原型', close:10, low:10, high:12, position:0, stage:'lower', lowerTouches:2, upperTouches:2, drift:-1, score:100, passes:true, series:[10,12,10,12,...Array(26).fill(10)]};
const candidate = {...reference, symbol:'000001', name:'候选'};
const result = {dates, requestedDays:dates.length, days:dates.length, start:dates[0], asOf:dates.at(-1), universe:3, covered:2, matched:1, excluded:{缺失:1}, reference, results:[candidate], warnings:[]};

async function client(t, options, middleware = [(req,res,next) => {req.user = {id:req.get('user')}; next();}]) {
  const app = express();
  app.use(express.json());
  app.post('/', ...middleware, createShapePool(options));
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  t.after(() => server.close());
  return async (body=input,user='a',extra={}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}`, {method:'POST', headers:{'Content-Type':'application/json',user,...extra}, body:JSON.stringify(body)});
    return [response.status, await response.json()];
  };
}

test('all fields are required and strict before scanning', async t => {
  let calls = 0;
  const post = await client(t,{run: body => {calls++; assert.deepEqual(body,input); return result;}});
  for (const change of [...Object.keys(input).map(key => ({[key]:undefined})), {extra:true}, {symbol:'00001'}, {symbol:'999999'}, {edge:20.5}, {maxDrift:2.5}, {days:'30'}, {days:29}, {days:181}, {days:30.1}, {mode:'other'}, {stage:'all'}, {minTouches:1.5}, {minTouches:7}, {maxDrift:0}, {maxDrift:51}, {edge:4}, {edge:31}, {limit:0}, {limit:51}, {limit:1.5}]) {
    assert.equal((await post({...input,...change}))[0],400);
  }
  assert.equal(calls,0);
  assert.deepEqual(await post(),[200,result]);
});

test('invalid worker outputs are rejected and never cached', async t => {
  let output;
  const post = await client(t,{run: () => output, rateLimit:() => true});
  for (const change of [{extra:true}, {reference:candidate}, {dates:dates.slice(1)}, {dates:dates.toReversed()}, {start:dates[2]}, {covered:4}, {excluded:{}}, {reference:{...reference,position:88}}, {matched:0}, {excluded:{missing:-1}}, {results:[reference]}, {results:[candidate,candidate], matched:2}, {warnings:[null]},
    ...[{score:101}, {passes:false}, {lowerTouches:1}, {stage:'upper'}, {position:-1}, {high:11}, {low:9}, {close:11}, {series:[10]}, {passes:'yes'}, {stage:'any'}, {drift:Infinity}, {extra:true}].map(fields => ({results:[{...candidate,...fields}]}))]) {
    output = {...result,...change};
    assert.equal((await post())[0],503,JSON.stringify(change));
  }
  output = result;
  assert.equal((await post({...input,stage:'upper'}))[0],503);
  assert.deepEqual(await post(),[200,result]);
});

test('Windows-compatible UTF-8 worker, timeout, malformed output and business errors', async t => {
  const scripts = ['import time; time.sleep(8)', `print('bad')`, `import json,sys
assert json.load(sys.stdin) == ${JSON.stringify(input)}
print(json.dumps({'error':'数据不完整'}, ensure_ascii=False))`];
  const post = await client(t,{run:body => runShapePool(body,{timeout:scripts.length===3 ? 100 : 5000,args:['-c',scripts.shift()]})});
  const [status,body] = await post();
  assert.equal(status,503);
  assert.match(body.error,/超时/);
  assert.equal((await post())[0],503);
  assert.deepEqual(await post(),[422,{error:'数据不完整'}]);
});

test('merges identical in-flight scans, caps workers and expires successes', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const timer = setTimeout(gate.resolve,3000);
  t.after(() => clearTimeout(timer));
  let calls = 0, now = 0;
  const post = await client(t,{now:() => now, run:async () => {
    if (++calls === 2) started.resolve();
    await gate.promise;
    return result;
  }});
  const first = post();
  const second = post({...input,mode:'path'});
  await started.promise;
  const duplicate = post(Object.fromEntries(Object.entries(input).reverse()),'b');
  try {
    assert.equal((await post({...input,stage:'same'}))[0],503);
  } finally { gate.resolve(); }
  for (const response of await Promise.all([first,second,duplicate])) assert.deepEqual(response,[200,result]);
  assert.equal((await post())[0],200);
  assert.equal(calls,2);
  now = 60_001;
  assert.equal((await post())[0],200);
  assert.equal(calls,3);
});

test('rate limits apply even to cached scans; platform limiter fails closed', async t => {
  let now = 0;
  const post = await client(t,{now:() => now, run:() => result});
  for (let i=0; i<6; i++) assert.equal((await post())[0],200);
  assert.equal((await post())[0],429);
  assert.equal((await post(input,'b'))[0],200);
  now = 60_001;
  assert.equal((await post())[0],200);
  let args;
  const platform = await client(t,{run:() => result,rateLimit:async (...params) => {
    if (args) throw new Error('Redis unavailable');
    args = params;
    return false;
  }});
  assert.equal((await platform())[0],429);
  assert.deepEqual(args,['shape-pool:a',6,60]);
  assert.equal((await platform())[0],503);
});

test('SQLite and platform auth reject unsigned, anonymous and cross-site requests', async t => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(),'shape-auth-'));
  const original = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(() => {
    if (original === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = original;
    rmSync(dir,{recursive:true,force:true});
  });
  for (const module of ['../../auth/sqlite-session.repository.ts','../../../platform/auth.mjs']) {
    const {protectWrite,requireAuth,authDb} = await import(module);
    try {
      const post = await client(t,{},[protectWrite,requireAuth]);
      assert.equal((await post())[0],403);
      const headers = {'X-App-Request':'stock-web'};
      assert.equal((await post(input,'a',headers))[0],401);
      assert.equal((await post(input,'a',{...headers,Origin:'https://other.invalid'}))[0],403);
    } finally { authDb?.close(); }
  }
});
