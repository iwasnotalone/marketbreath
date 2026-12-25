import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import express from 'express';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
process.env.AGENT_STACK='postgres';
const {pool,migrate}=await import('./platform/db.mjs');
const {researchRouter}=await import('./platform/routes.mjs');
const {errors}=await import('./platform/bootstrap.mjs');
const {AdminModule}=await import('./modules/admin/admin.controller.ts');
const {NestFactory}=await import('@nestjs/core');

test('platform agent effectiveness',{timeout:60000},async t=>{
  const lite=new PGlite();await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1});
  const original=pool.query;
  pool.query=db.query.bind(db);
  const app=await NestFactory.create(AdminModule,{logger:false,bodyParser:false,abortOnError:false});
  app.use('/api/research',express.json(),researchRouter);app.use(errors);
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
  const get=(query='',role='admin')=>fetch(`${base}/api/admin/agent-effectiveness${query}`,{headers:{Cookie:cookies[role]||''}});
  await t.test('requires an admin session and validates the whole query',async()=>{
    assert.equal((await get('','guest')).status,401);
    assert.equal((await get('','user')).status,403);
    for(const query of ['days=','days=07','days=7.0','days=2','days=7&days=1','days[]=1','extra=1']){
      assert.equal((await get('?'+query)).status,400,query);
    }
  });
  await t.test('empty windows preserve unknowns',async()=>{
    for(const days of [7,1,30]){
      const response=await get(days===7?'':`?days=${days}`);
      assert.equal(response.status,200);
      assert.deepEqual(await response.json(),{tasks:0,successRate:null,p50Ms:null,p95Ms:null,costMicros:null,
        settled:0,tokens:null,rated:0,usefulRate:null,toolRated:0,toolApprovalRate:null,models:[],users:[],tools:[],recent:[]});
    }
  });
  await t.test('rating CRUD is owner-only and tool opinions require actual calls',async()=>{
    const id=randomUUID();
    await db.query(`INSERT INTO agent_tasks(id,owner_id,kind,status,input,result,trace_id,idempotency_key)
      VALUES($1,$2,'analysis','completed','{}','{\"toolCalls\":[]}','rating','rating')`,[id,owner]);
    const request=(method,body,role='user')=>fetch(`${base}/api/research/jobs/${id}/rating`,{
      method,headers:{Cookie:cookies[role]||'','Content-Type':'application/json','X-App-Request':'stock-web'},body:JSON.stringify(body)});
    async function check(method,body,rating){
      const response=await request(method,body);
      assert.equal(response.status,200);
      assert.deepEqual(await response.json(),{rating});
    }
    const first={useful:false,toolsOk:null},edited={useful:true,toolsOk:false};
    assert.equal((await request('GET',undefined,'guest')).status,401);
    await check('GET',undefined,null);
    for(const body of [{},{useful:1},{...first,extra:true},{useful:true,toolsOk:'yes'},edited]){
      assert.equal((await request('PUT',body)).status,400);
    }
    await check('PUT',first,first);
    for(const method of ['GET','PUT','DELETE']){
      assert.equal((await request(method,method==='PUT'?{useful:true}:method==='DELETE'?{}:undefined,'admin')).status,404);
    }
    await check('GET',undefined,first);
    await db.query(`UPDATE agent_tasks SET result='{\"toolCalls\":[{\"name\":\"analyze_stock\"}]}' WHERE id=$1`,[id]);
    await check('PUT',edited,edited);
    await check('GET',undefined,edited);
    const report=await (await get('?days=7')).json();
    assert.equal(report.rated,1);assert.equal(report.usefulRate,100);assert.equal(report.toolApprovalRate,0);
    await check('DELETE',{},null);
    await check('GET',undefined,null);
    await db.query('DELETE FROM agent_tasks WHERE id=$1',[id]);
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
      SELECT gen_random_uuid(),task_id,id,'answer','model-a',s,u::jsonb FROM task_attempts CROSS JOIN
      (VALUES ('completed','{\"total_tokens\":8}'),('completed','{\"input_tokens\":3,\"output_tokens\":2}'),
        ('completed','{\"prompt_tokens\":4,\"completion_tokens\":0}'),('rejected',null),('unknown','{\"total_tokens\":\"bad\"}')) v(s,u)`);
    await db.query(`INSERT INTO tool_runs(task_id,attempt_id,call_id,detail)
      SELECT task_id,id,k,d::jsonb FROM task_attempts CROSS JOIN (VALUES ('a','{\"name\":\"analyze_stock\",\"status\":\"failed\",\"error\":\"private\"}'),
        ('b','{\"name\":\"analyze_stock\",\"status\":\"completed\",\"cached\":true}')) v(k,d)`);
    await db.query(`INSERT INTO ai_budgets(id,owner_id,task_id,kind,provider,model,status,daily_reserved,bonus_reserved,reserved_micros,cost_micros,policy)
      SELECT gen_random_uuid(),owner_id,id,kind,'provider','model-a',CASE WHEN trace_id='bad' THEN 'review' ELSE 'settled' END,
        1,0,900,123,'{}' FROM agent_tasks WHERE trace_id IN ('start','old','bad')`);
    await db.query(`INSERT INTO answer_ratings(task_id,owner_id,useful,tools_ok)
      SELECT id,owner_id,true,false FROM agent_tasks WHERE trace_id IN ('start','old')`);
    await db.query(`INSERT INTO agent_tasks(id,owner_id,kind,input,trace_id,idempotency_key,created_at)
      VALUES(gen_random_uuid(),$1,'index','{}','private','other','2026-01-02 04:00Z')`,[owner]);
    const {agentEffectiveness}=await import('./platform/effectiveness.mjs');
    const m=await agentEffectiveness(db,1,new Date('2026-01-02T06:00Z'));
    const {models,users,tools,recent,...summary}=m;
    assert.deepEqual(summary,{tasks:5,successRate:33.33,p50Ms:250,p95Ms:385,tokens:17,costMicros:123,settled:1,
      rated:1,usefulRate:100,toolRated:1,toolApprovalRate:0});
    assert.deepEqual(models,[{name:'model-a',calls:5,failed:2,tokens:17,costMicros:123}]);
    assert.deepEqual(users,[{name:users[0].name,tasks:5,tokens:17,costMicros:123}]);
    assert.deepEqual(tools,[{name:'analyze_stock',calls:2,failed:1,cached:1}]);
    assert.equal(recent[0].durationMs,null);
    assert.equal(recent.at(-1).steps.length,7);
    assert.equal(recent.at(-1).costMicros,123);
    assert.doesNotMatch(JSON.stringify(m),new RegExp(`private|${owner}`));
  });
  await t.test('group and trace limits never truncate headline totals',async()=>{
    await db.query(`INSERT INTO agent_tasks(id,owner_id,kind,input,trace_id,idempotency_key,created_at)
      SELECT gen_random_uuid(),$1,'analysis','{}',n::text,n::text,timestamptz '2026-03-01 04:00Z'+n*interval '1 second' FROM generate_series(1,25) n`,[owner]);
    await db.query(`INSERT INTO task_attempts(id,task_id,number,status)
      SELECT gen_random_uuid(),id,1,status FROM agent_tasks WHERE trace_id='25'`);
    await db.query(`INSERT INTO model_calls(id,task_id,attempt_id,kind,model,status,usage)
      SELECT gen_random_uuid(),a.task_id,a.id,'answer','model-'||n,'completed','{\"total_tokens\":1}'
      FROM task_attempts a JOIN agent_tasks t ON t.id=a.task_id CROSS JOIN generate_series(1,45) n WHERE trace_id='25'`);
    const {agentEffectiveness}=await import('./platform/effectiveness.mjs');
    const m=await agentEffectiveness(db,7,new Date('2026-03-01T05:00Z'));
    assert.equal(m.models.length,20);assert.equal(m.recent.length,20);
    assert.equal(m.recent[0].steps.length,40);assert.equal(m.recent[0].tokens,45);
    assert.equal(m.tasks,25);assert.equal(m.tokens,45);
  });
});
