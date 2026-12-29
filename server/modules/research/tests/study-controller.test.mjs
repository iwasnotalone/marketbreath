import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.argv[2] !== '--study-child') {
  test('ResearchModule registers StudyController instead of legacy POST handlers', () => {
    const source = readFileSync(new URL('../research.module.ts', import.meta.url), 'utf8');
    assert.match(source, /StudyController/);
    assert.doesNotMatch(source, /createReverseStudy|createShapePool|app\.post\(/);
  });
  for (const stack of ['sqlite', 'postgres']) test(`AppModule study HTTP: ${stack}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'study-http-'));
    try {
      const child = spawnSync(process.execPath, [import.meta.filename, '--study-child'], {
        encoding:'utf8', timeout:30000, env:{SystemRoot:process.env.SystemRoot, NODE_ENV:'test',
          AGENT_STACK:stack, DATA_DIR:dir, DOTENV_CONFIG_PATH:join(dir,'missing.env'), DAILY_PICKS_DB:join(dir,'picks.sqlite')},
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stdout + child.stderr);
    } finally { rmSync(dir, {recursive:true, force:true, maxRetries:3}); }
  });
} else {
  const postgres = process.env.AGENT_STACK === 'postgres';
  const redis = 'data:text/javascript,' + encodeURIComponent(`
    export const calls = [];
    export async function rateLimit(...args) {
      calls.push(args);
      const count = calls.filter(([key]) => key === args[0]).length;
      if (count > 7) throw Error('offline');
      return count <= 6;
    }
    export async function cache() { return { ping: async () => 'PONG' }; }`);
  registerHooks({resolve(specifier, context, next) {
    if (context.parentURL?.includes('/modules/research/') && specifier.endsWith('/platform/redis.mjs')) {
      return {url:redis, shortCircuit:true};
    }
    return next(specifier,context);
  }});
  const {calls} = await import(redis);
  const {NestFactory} = await import('@nestjs/core');
  const {default:express} = await import('express');
  const {AppModule} = await import('../../../app.module.ts');
  const {ResearchModule,bodyErrors} = await import('../research.module.ts');
  assert.ok(Reflect.getMetadata('controllers', ResearchModule)?.some(c => c.name === 'StudyController'));
  const {StudyRunner} = await import('../study.runner.ts');
  const auth = postgres ? await import('../../../platform/auth.mjs') : await import('../../auth/sqlite-session.repository.ts');
  const owner = randomUUID(), token = randomUUID().replaceAll('-', '').repeat(2);
  const hash = createHash('sha256').update(token).digest('hex');
  if (postgres) {
    const {pool} = await import('../../../platform/db.mjs');
    pool.query = async (sql, params) => {
      assert.match(sql, /app_sessions/);
      assert.deepEqual(params, [hash]);
      return {rows:[{id:owner,role:'user'}]};
    };
  } else {
    auth.authDb.prepare('INSERT INTO users(id,username,nickname,password,created_at) VALUES(?,?,?,?,?)')
      .run(owner,'alice','Alice','unused',new Date().toISOString());
    auth.authDb.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash,owner,Date.now()+60000);
  }
  const app = await NestFactory.create(AppModule,{logger:false,abortOnError:false,bodyParser:false});
  try {
    const http = app.getHttpAdapter().getInstance();
    http.use(express.json({limit:'512kb'}));
    http.use(['/api/research/reverse-study','/api/research/shape-pool'],bodyErrors);
    const runner = app.get(StudyRunner);
    const inputs = {
      'reverse-study':{cases:[{symbol:'000001',date:'2024-02-29'}],horizon:10,threshold:5},
      'shape-pool':{symbol:'603893',days:30,mode:'logic',stage:'same',minTouches:2,maxDrift:15,edge:20,limit:20},
    };
    const runs = [];
    runner.reverse = body => { runs.push(body); return {error:'反向夹具'}; };
    runner.shape = body => { runs.push(body); return {error:'形态夹具'}; };
    await app.listen(0,'127.0.0.1');
    const root = await app.getUrl() + '/api/research/';
    const signed = {'X-App-Request':'stock-web'};
    const headers = {...signed,cookie:'stock_session='+token};
    for (const [route,input] of Object.entries(inputs)) {
      const post = (body=JSON.stringify(input), extra=headers) => fetch(root+route,{
        method:'POST',headers:{'Content-Type':'application/json',...extra},body,
      });
      assert.equal((await post(undefined,{})).status,403);
      assert.equal((await post(undefined,signed)).status,401);
      assert.equal((await post(undefined,{...headers,Origin:'https://other.invalid'})).status,403);
      assert.deepEqual(await (await post('{')).json(),{error:'请求内容不是有效的 JSON'});
      assert.equal((await post(' '.repeat(512*1024)+'{}')).status,413);
      assert.equal((await post('{}')).status,400);
      assert.equal(runs.length,0);
      for (let i=0; i<6; i++) {
        const res = await post();
        assert.equal(res.status,422);
        assert.deepEqual(await res.json(),{error:route==='reverse-study'?'反向夹具':'形态夹具'});
        assert.deepEqual(runs.shift(),input);
      }
      const limited = await post();
      assert.equal(limited.status,429);
      assert.equal(limited.headers.get('retry-after'),'60');
      if (postgres) assert.equal((await post()).status,503);
      assert.deepEqual(calls.splice(0),postgres ? Array(8).fill([route+':'+owner,6,60]) : []);
      assert.equal(runs.length,0);
    }
    // 研究接口已由控制器/平台路由接管，未登录读取统一 401。
    assert.equal((await fetch(root+'stats')).status,401);
  } finally { await app.close(); }
}
