import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
process.env.AGENT_STACK='postgres';
const {pool,migrate}=await import('../../../platform/db.mjs');
const {errors}=await import('../../../platform/bootstrap.mjs');
const {AdminModule}=await import('../../admin/admin.controller.ts');
const {NestFactory}=await import('@nestjs/core');

test('platform agent metrics',{timeout:60000},async t=>{
  const lite=new PGlite();await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1});
  const original=pool.query;
  pool.query=db.query.bind(db);
  const app=await NestFactory.create(AdminModule,{logger:false,bodyParser:false,abortOnError:false});
  app.use(errors);
  await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();
  const server=app.getHttpServer();
  t.after(async()=>{
    pool.query=original;
    server.closeAllConnections();
    await app.close();
    await db.end();await lite.close();
  });
  await migrate(db);
  const owner=randomUUID(),cookies={};
  for(const role of ['admin','user']){
    const id=role==='user'?owner:randomUUID(),token=randomBytes(32).toString('hex');
    await db.query('INSERT INTO app_users(id,phone,nickname,role) VALUES($1,$2,$3,$4)',[id,role,'private',role]);
    await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex'),id]);
    cookies[role]='stock_session='+token;
  }
  const get=(query='',role='admin')=>fetch(`${base}/api/admin/agent-metrics${query}`,{headers:{Cookie:cookies[role]||''}});
  await t.test('requires an admin session and validates the whole query',async()=>{
    assert.equal((await get('','guest')).status,401);
    assert.equal((await get('','user')).status,403);
    for(const query of ['days=','days=07','days=7.0','days=2','days=7&days=1','days[]=1','extra=1']){
      assert.equal((await get('?'+query)).status,400,query);
    }
  });
  await t.test('empty windows preserve unknowns and fill calendar dates',async()=>{
    for(const days of [7,1,30]){
      const response=await get(days===7?'':`?days=${days}`);
      assert.equal(response.status,200);
      const m=await response.json();
      assert.equal(m.days,days);assert.equal(m.daily.length,days);
      assert.equal(new Date(m.generatedAt).toISOString(),m.generatedAt);
      assert.deepEqual(m.tasks,{total:0,completed:0,failed:0,needsReview:0,cancelled:0,pending:0,successRate:null,p50Ms:null,p95Ms:null});
      assert.deepEqual(m.models,{calls:0,failed:0,tokens:null,meteredCalls:0});
      assert.deepEqual(m.tools,{calls:0,failed:0,cached:0});assert.deepEqual(m.recent,[]);
    }
  });
  await t.test('Shanghai midnight, independent fan-outs, terminal durations and privacy',async()=>{
    await db.query(`INSERT INTO agent_tasks(id,owner_id,kind,status,input,error,trace_id,idempotency_key,created_at,updated_at)
      SELECT gen_random_uuid(),$1,'analysis',status,'{\"question\":\"private\"}','private',k,k,ts,ts+ms*interval '1 ms'
      FROM (VALUES ('old','completed',timestamptz '2026-01-01 15:59:59.999Z',100),
        ('start','completed','2026-01-01 16:00Z',100),('bad','failed','2026-01-02 01:00Z',200),
        ('review','needs_review','2026-01-02 02:00Z',300),('stop','cancelled','2026-01-02 03:00Z',400),
        ('live','running','2026-01-02 04:00Z',500),('future','queued','2026-01-02 12:00Z',0)) v(k,status,ts,ms)`,[owner]);
    await db.query(`INSERT INTO task_attempts(id,task_id,number,status)
      SELECT gen_random_uuid(),id,1,status FROM agent_tasks WHERE trace_id IN ('old','start')`);
    await db.query(`INSERT INTO model_calls(id,task_id,attempt_id,kind,model,status,usage)
      SELECT gen_random_uuid(),task_id,id,'answer','private',s,u::jsonb FROM task_attempts CROSS JOIN
      (VALUES ('completed','{\"total_tokens\":8}'),('completed','{\"input_tokens\":3,\"output_tokens\":2}'),
        ('completed','{\"prompt_tokens\":4,\"completion_tokens\":0}'),('rejected',null),('unknown','{\"total_tokens\":\"bad\"}')) v(s,u)`);
    await db.query(`INSERT INTO tool_runs(task_id,attempt_id,call_id,detail)
      SELECT task_id,id,k,d::jsonb FROM task_attempts CROSS JOIN (VALUES ('a','{\"status\":\"failed\",\"error\":\"private\"}'),
        ('b','{\"status\":\"completed\",\"cached\":true}')) v(k,d)`);
    const {agentMetrics}=await import('../../../platform/observability.mjs');
    const at=new Date('2026-01-02T06:00:00.000Z');
    const m=await agentMetrics(db,1,at);
    assert.deepEqual(m.tasks,{total:5,completed:1,failed:1,needsReview:1,cancelled:1,pending:1,successRate:33.33,p50Ms:250,p95Ms:385});
    assert.deepEqual(m.models,{calls:5,failed:2,tokens:17,meteredCalls:3});
    assert.deepEqual(m.tools,{calls:2,failed:1,cached:1});
    assert.deepEqual(m.daily,[{date:'2026-01-02',total:5,completed:1,failed:1}]);
    assert.deepEqual(m.recent[0],{traceId:'live',kind:'analysis',status:'running',durationMs:null,createdAt:'2026-01-02T04:00:00.000Z'});
    assert.equal(m.recent.at(-1).durationMs,100);
    assert.doesNotMatch(JSON.stringify(m),new RegExp(`private|${owner}`));
    await db.query(`INSERT INTO agent_tasks(id,owner_id,kind,input,trace_id,idempotency_key,created_at)
      SELECT gen_random_uuid(),$1,'index','{}',n::text,n::text,timestamptz '2026-01-02 05:00Z'+n*interval '1 second' FROM generate_series(1,25) n`,[owner]);
    const week=await agentMetrics(db,7,at);
    assert.equal(week.recent.length,20);assert.equal(week.recent.at(-1).traceId,'6');
    assert.deepEqual(week.daily.at(-2),{date:'2026-01-01',total:1,completed:1,failed:0});
  });
});
