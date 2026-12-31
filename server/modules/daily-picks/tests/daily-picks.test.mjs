import test from 'node:test';
import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import { DailyPicksModule } from '../daily-picks.controller.ts';
import { DailyPicksService } from '../daily-picks.service.ts';
import * as daily from '../daily-picks.repository.ts';

const empty = {runs:[],run:null,items:[],stats:[]};
const bar = {date:'2026-12-18',open:10,close:11,low:9,high:12,volume:100,amount:1050};

test('bars requires authentication, a batch and one six-digit code', async t => {
  const calls = [];
  const {get} = await fixture(t,{run:(...args)=>{
    calls.push(args);
    if (args[1]==='error') throw new Error('private');
    return {bars:args[1]==='missing' ? [] : [bar]};
  }});
  const path = 'bars?id=a-12&code=000001';
  assert.equal((await get(path,'')).status,401);
  for (const query of ['bars?id=a','bars?code=000001','bars?id=--mode&code=000001',
    'bars?id=a&code=12345','bars?id=a&code=abc123',path+'7',path+'&code=000002',path+'&x=1']) {
    assert.equal((await get(query)).status,400);
  }
  const response = await get(path);
  assert.deepEqual(calls,[['bars','a-12','000001']]);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{bars:[bar]});
  const failed = await get('bars?id=error&code=000001');
  assert.equal(failed.status,503);
  assert.doesNotMatch(await failed.text(),/private/);
  assert.deepEqual(await (await get('bars?id=missing&code=000001')).json(),{bars:[]});
});

test('bars readers are bounded independently of list polling', async () => {
  const pending = Promise.withResolvers();
  const service = new DailyPicksService({run:mode=>mode==='bars' ? pending.promise : empty});
  const reads = Array.from({length:4},()=>service.bars('a','000001'));
  assert.equal((await service.bars('a','000002')).ok,false);
  assert.equal((await service.list()).ok,true);
  pending.resolve({bars:[]});
  await Promise.all(reads);
  assert.equal((await service.bars('a','000002')).ok,true);
});

test('bars worker receives both keys and validates OHLCV output', async () => {
  const probe = data => daily.runDaily('bars','a-12',{env:{PYTHON_BIN:process.execPath},code:'000001',
    args:['-e',`require('node:assert/strict').deepEqual(process.argv.slice(-6),
      ['--mode','bars','--id','a-12','--code','000001']);console.log(JSON.stringify(${JSON.stringify(data)}))`,'--']});
  assert.deepEqual(await probe({bars:[bar]}),{bars:[bar]});
  await assert.rejects(probe({bars:[{...bar,close:null}]}),daily.WorkerFailure);
});
const auth = {
  requireAuth(req,res,next){ return req.get('role') ? next() : res.sendStatus(401); },
  requireAdmin(req,res,next){ return req.get('role') === 'admin' ? next() : res.sendStatus(403); },
  protectWrite(req,res,next){ return req.get('X-App-Request') === 'stock-web' ? next() : res.sendStatus(403); },
};
async function fixture(t, options) {
  const app = await NestFactory.create(DailyPicksModule.register(auth,{env:{},...options}),
    {logger:false,abortOnError:false});
  t.after(() => app.close());
  await app.listen(0,'127.0.0.1');
  const service = app.get(DailyPicksService);
  const url = `${await app.getUrl()}/api/daily-picks/`;
  const get = (query='',role='user') => fetch(url + query,{headers:{role}});
  const post = (role='admin',body={},header='stock-web') => fetch(url+'scan', {
    method:'POST',headers:{role,'Content-Type':'application/json','X-App-Request':header},body:JSON.stringify(body),
  });
  const postNow = (role='user',body={},header='stock-web',query='') => fetch(url+'now'+query, {
    method:'POST',headers:{role,'Content-Type':'application/json','X-App-Request':header},body:JSON.stringify(body),
  });
  return {tick:service.tick.bind(service),start:service.start.bind(service),get,post,postNow};
}

test('authenticated list validates id and bounds concurrent readers', async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const {get} = await fixture(t,{run:(mode,id)=>{ started.resolve([mode,id]); return pending.promise; }});
  assert.equal((await get('','')).status,401);
  for (const query of ['?id=--mode','?id=a&id=b','?mode=warm']) assert.equal((await get(query)).status,400);
  const first = get('?id=a-12');
  assert.deepEqual(await started.promise,['list','a-12']);
  assert.equal((await get('?id=b')).status,503);
  pending.resolve(empty);
  const response = await first;
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{...empty,busy:false});
});

test('manual scan requires protected admin write, returns immediately, excludes overlap and cools down', async t => {
  const pending = Promise.withResolvers();
  const {post,get} = await fixture(t,{run:mode => mode==='list' ? empty : pending.promise});
  assert.equal((await post('',{},'')).status,403);
  assert.equal((await post('')).status,401);
  assert.equal((await post('user')).status,403);
  assert.equal((await post('admin',{},'')).status,403);
  assert.equal((await post('admin',{mode:'close'})).status,400);
  assert.equal((await post()).status,202);
  assert.equal((await post()).status,409);
  assert.equal((await (await get()).json()).busy,true);
  pending.reject(new Error('private-path'));
  const data = await (await get()).json();
  assert.equal(data.busy,false);
  assert.match(data.notice,/失败/);
  assert.doesNotMatch(data.notice,/private-path/);
  assert.equal((await post()).status,429);
});

test('now filter allows ordinary users, validates empty input, shares busy lock and cools down', async t => {
  const pending = Promise.withResolvers();
  const modes = [];
  const {postNow,get} = await fixture(t,{
    now:()=>123_456,
    run:(mode)=>{ modes.push(mode); return mode==='list' ? empty : pending.promise; },
  });
  assert.equal((await postNow('',{},'')).status,403);
  assert.equal((await postNow('')).status,401);
  assert.equal((await postNow('user',{},'')).status,403);
  assert.equal((await postNow('user',{mode:'now'})).status,400);
  assert.equal((await postNow('user',{},'stock-web','?mode=now')).status,400);
  const accepted = await postNow('user');
  assert.equal(accepted.status,202);
  assert.deepEqual(await accepted.json(),{busy:true});
  assert.deepEqual(modes,['now']);
  assert.equal((await postNow('user')).status,409);
  assert.equal((await (await get()).json()).busy,true);
  pending.resolve({...empty,run:{date:'2026-12-18',count:9}});
  await new Promise(resolve => setImmediate(resolve));
  const done = await (await get()).json();
  assert.equal(done.busy,false);
  assert.match(done.notice,/实时筛选.*9 条/);
  const cooled = await postNow('user');
  assert.equal(cooled.status,429);
  assert.equal(cooled.headers.get('retry-after'),'10');
  assert.match((await cooled.json()).error,/10 秒/);
  assert.equal(modes.filter(mode => mode==='now').length,1);
});

test('now filter reports failures clearly without leaking worker details', async t => {
  const pending = Promise.withResolvers();
  const {postNow,get} = await fixture(t,{run:mode => mode==='list' ? empty : pending.promise});
  assert.equal((await postNow()).status,202);
  pending.reject(new Error('private-check-mode-detail'));
  await new Promise(resolve => setImmediate(resolve));
  const data = await (await get()).json();
  assert.equal(data.busy,false);
  assert.match(data.notice,/实时筛选失败/);
  assert.doesNotMatch(data.notice,/private-check-mode-detail/);
});

const stamp = when => Date.parse(when+'Z');

test('Shanghai weekday schedule defaults on, supports opt-out, skips old slots and retries only missed closes', async t => {
  const calls = [];
  const run = mode => {
    if (mode!=='list') calls.push(mode);
    return mode==='warm' ? {total:10} : empty;
  };
  const off = await fixture(t,{env:{DAILY_PICKS_SCHEDULE:'0'},run});
  assert.equal(off.start(),undefined);
  await off.tick(stamp('2026-12-16T07:15'));
  const {tick,get} = await fixture(t,{run});
  for (const when of ['2026-12-12T07:15','2026-12-12T07:30','2026-12-16T06:30','2026-12-16T07:10',
    '2026-12-16T07:15','2026-12-16T07:15:35','2026-12-16T07:30','2026-12-16T11:00']) await tick(stamp(when));
  assert.deepEqual(calls,['close','warm']);
  assert.equal((await (await get()).json()).notice,undefined);
  await tick(stamp('2026-12-17T07:30'));
  assert.deepEqual(calls,['close','warm','close']);
});

test('failed close retries once at 15:30 and clears the failure', async t => {
  const calls = [];
  const {tick,get} = await fixture(t,{run:mode=>{
    if (mode!=='list' && calls.push(mode)===1) throw new Error('private');
    return empty;
  }});
  await tick(stamp('2026-12-16T07:15'));
  assert.match((await (await get()).json()).notice,/close.*失败/);
  await tick(stamp('2026-12-16T07:30'));
  await tick(stamp('2026-12-16T07:30:30'));
  assert.deepEqual(calls,['close','close']);
  assert.equal((await (await get()).json()).notice,undefined);
});

test('manual scan shares scheduled lock and missed close retries', async t => {
  const pending = Promise.withResolvers();
  const calls = [];
  const {tick,get,post} = await fixture(t,{run:mode=>{
    if (mode==='list') return empty;
    calls.push(mode);
    return pending.promise;
  }});
  assert.equal((await post()).status,202);
  await tick(stamp('2026-12-16T07:15'));
  assert.match((await (await get()).json()).notice,/close.*跳过/);
  pending.resolve(empty);
  await new Promise(resolve=>setImmediate(resolve));
  await tick(stamp('2026-12-16T07:30'));
  assert.deepEqual(calls,['manual','close']);
});

test('one now worker response preserves all five picks, scores, flow source and legacy runs', async () => {
  const data = {...empty,runs:[{id:'legacy'}],run:{version:2,flowSource:'AKShare',count:5},
    items:['pullback','kline','engulf_flow','kdj','trend'].map(strategy=>({strategy,score:2,compositeScore:80,reason:'入选'}))};
  assert.deepEqual(await daily.runDaily('now',undefined,{env:{PYTHON_BIN:process.execPath},
    args:['-e',`console.log(JSON.stringify(${JSON.stringify(data)}))`,'--']}),data);
});

test('live scan uses configured market Python and exposes only known time restrictions', async () => {
  const probe = message => daily.runDaily('now',undefined,{
    env:{BREADTH_PYTHON_BIN:process.execPath},
    args:['-e',`console.error(${JSON.stringify(message)});process.exit(1)`,'--'],
  });
  await assert.rejects(probe('每日选股失败：非实时交易时段：仅允许9:30-11:30、13:00-15:00或收盘后当日快照'),/13:00/);
  await assert.rejects(probe('每日选股失败：周末无实时行情'),/周末/);
  await assert.rejects(probe('每日选股失败：private'),/选股执行失败，请检查行情与服务状态/);
});

test('worker passes literal arguments, bounds output/time and hides stderr on failure', async () => {
  const invoke = (source,options={}) => daily.runDaily('list','a-12',{
    env:{PYTHON_BIN:process.execPath,DAILY_PICKS_DB:'shared.sqlite',DAILY_PICKS_WECOM_WEBHOOK:'private'},
    args:['-e',source,'--'],...options,
  });
  const data = await invoke(`console.log(JSON.stringify({...${JSON.stringify(empty)},
    runs:process.argv.slice(1),notice:process.env.DAILY_PICKS_WECOM_WEBHOOK}))`);
  assert.deepEqual(data.runs,['--db','shared.sqlite','--mode','list','--id','a-12']);
  assert.equal(data.notice,undefined);
  await assert.rejects(invoke('process.stderr.write("private"); process.exit(2)'),e=>!String(e).includes('private'));
  await assert.rejects(invoke('console.log("{}")'));
  await assert.rejects(invoke('console.log("x".repeat(10000))',{maxBuffer:64}),/超限/);
  await assert.rejects(invoke('setInterval(()=>{},1000)',{timeout:80}),/超时/);
  assert.deepEqual(await daily.runDaily('warm',undefined,{env:{PYTHON_BIN:process.execPath},
    args:['-e','console.log(JSON.stringify({total:10}))','--']}),{total:10});
  const nowArgs = await daily.runDaily('now',undefined,{env:{PYTHON_BIN:process.execPath,
    DAILY_PICKS_DB:'now.sqlite'},args:['-e',`console.log(JSON.stringify({...${JSON.stringify(empty)},runs:process.argv.slice(1)}))`,'--']});
  assert.deepEqual(nowArgs.runs,['--db','now.sqlite','--mode','now']);
});

test('WeCom uses only configured robot, reports scan and delivery failures without secrets', async t => {
  const sent = [];
  const fetchImpl = async (url,opts) => {
    sent.push([url,opts]);
    return Response.json({errcode:sent.length===1 ? 0 : 40001});
  };
  const env = {DAILY_PICKS_SCHEDULE:'1',DAILY_PICKS_WECOM_WEBHOOK:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fake'};
  const run = mode => {
    if (mode==='close' && sent.length) throw new Error('private');
    return {...empty,run:{date:'2026-12-16',count:17}};
  };
  const {tick,get} = await fixture(t,{env,fetchImpl,run});
  await tick(Date.parse('2026-12-16T07:15Z'));
  assert.equal(sent.length,1);
  const [url,opts] = sent[0];
  assert.equal(String(url),env.DAILY_PICKS_WECOM_WEBHOOK);
  assert.equal(opts.redirect,'error');
  assert.equal(opts.method,'POST');
  assert.ok(opts.signal instanceof AbortSignal);
  const msg = JSON.parse(opts.body);
  assert.equal(msg.msgtype,'text');
  assert.match(msg.text.content,/close.*17/);
  await tick(Date.parse('2026-12-17T07:15Z'));
  assert.match(JSON.parse(sent[1][1].body).text.content,/close.*失败/);
  const data = await (await get()).json();
  assert.match(data.notice,/执行失败.*通知失败/);
  assert.doesNotMatch(JSON.stringify([data,sent.map(([,o])=>o.body)]),/private|fake/);
  const bad = await fixture(t,{env:{...env,DAILY_PICKS_WECOM_WEBHOOK:'https://example.org/'},fetchImpl,run});
  await bad.tick(Date.parse('2026-12-16T07:15Z'));
  assert.equal(sent.length,2);
  assert.match((await (await bad.get()).json()).notice,/通知失败/);
});
