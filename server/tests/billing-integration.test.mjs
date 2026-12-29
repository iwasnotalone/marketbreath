import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import express from 'express';
import {once} from 'node:events';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import pg from 'pg';
process.env.AGENT_STACK='postgres';
process.env.CODEXCN_MODEL='test-billing';process.env.CODEXCN_API_KEY='test-only';
const {pool,migrate}=await import('../platform/db.mjs');
const {Billing}=await import('../platform/billing.mjs');
const {Store}=await import('../platform/store.mjs');
const {Models}=await import('../platform/models.mjs');
const {NestFactory}=await import('@nestjs/core');
const {errors}=await import('../platform/bootstrap.mjs');
test('live request paths enforce billing before provider calls and preserve immutable task reservations',{timeout:60000},async()=>{
  const lite=new PGlite();await lite.waitReady;const db=new pg.Pool({...createPgConfig(lite),max:1});const billing=new Billing(db),store=new Store(db);
  const originalQuery=pool.query,originalConnect=pool.connect;pool.query=db.query.bind(db);pool.connect=db.connect.bind(db);
  const {BillingModule}=await import('../modules/billing/billing.controller.ts');
  const {KnowledgeDraftModule}=await import('../modules/knowledge/draft.controller.ts');
  const {TradingStrategyModule}=await import('../modules/strategy/trading.controller.ts');
  const {Module}=await import('@nestjs/common');
  class BillingFixture {}
  Module({imports:[BillingModule,KnowledgeDraftModule,TradingStrategyModule]})(BillingFixture);
  const app=await NestFactory.create(BillingFixture,{logger:false,bodyParser:false,abortOnError:false});
  app.use(express.json());
  const server=app.getHttpServer();
  let providerCalls=0;const bodies=[];
  const provider=express();provider.use(express.json());provider.post('/responses',(req,res)=>{
    providerCalls++;bodies.push(req.body);
    const value=JSON.stringify({title:'fixture',symbol:'000001',entryMode:'fixed',buyPrice:10,sellPrice:12,stopLoss:9,rationale:'fixture'});
    res.set('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',usage:{input_tokens:100,output_tokens:50},output:[{type:'message',content:[{type:'output_text',text:value}]}]}})+'\n\n');
  });
  const upstream=provider.listen(0,'127.0.0.1');await once(upstream,'listening');process.env.CODEXCN_BASE_URL=`http://127.0.0.1:${upstream.address().port}`;
  const owner=randomUUID(),admin=randomUUID();let cookie,adminCookie;
  try{
    await migrate(db);
    app.use(errors);
    await app.listen(0,'127.0.0.1');const base=`${await app.getUrl()}/api`;
    for(const [id,phone,role] of [[owner,'13822220001','user'],[admin,'13822220002','admin']]){
      await db.query('INSERT INTO app_users(id,phone,nickname,role) VALUES($1,$2,$3,$4)',[id,phone,'fixture',role]);const token=randomBytes(32).toString('hex');await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex'),id]);if(id===owner)cookie='stock_session='+token;else adminCookie='stock_session='+token;
    }
    const request=(route,body,session=cookie)=>fetch(base+route,{method:body?'POST':'GET',headers:{Cookie:session,'Content-Type':'application/json','X-App-Request':'stock-web'},...(body?{body:JSON.stringify(body)}:{})});
    assert.equal((await request('/admin/billing')).status,403);assert.equal((await request('/credits',null,'')).status,401);
    for(const [session,status,payload] of [['',401,{error:'请先登录',code:'UNAUTHORIZED'}],[cookie,403,{error:'仅管理员可访问'}],[adminCookie,403,{error:'请求验证失败'}]]){
      const response=await fetch(base+'/admin/billing/settings',{method:'POST',headers:{Cookie:session}});
      assert.equal(response.status,status);assert.deepEqual(await response.json(),payload);
    }
    assert.equal((await request('/admin/billing?owner=bad',null,adminCookie)).status,400);
    const missing=await request(`/admin/billing/users/${randomUUID()}`,{dailyCredits:null,disabled:false,addCredits:0},adminCookie);
    assert.equal(missing.status,404);assert.deepEqual(await missing.json(),{error:'用户不存在'});
    const config={...await billing.settings(),mode:'cost',rates:{chatgpt:{model:'test-billing',input:2,output:8,cached:0.5}},backtestsPerDay:1};
    assert.equal((await request('/admin/billing/settings',config)).status,403);
    assert.equal((await request('/admin/billing/settings',config,adminCookie)).status,200);
    const input={question:'fixture',conversationId:randomUUID(),modelProvider:'chatgpt',agentTools:true};
    const task=await store.submit(owner,'analysis',input,'same');
    assert.equal((await store.submit(owner,'analysis',input,'same')).id,task.id);
    await assert.rejects(store.submit(owner,'analysis',{...input,conversationId:randomUUID()},'new'),/已有 AI/);
    const budget=(await db.query('SELECT * FROM ai_budgets WHERE task_id=$1',[task.id])).rows[0];assert.ok(budget);
    const claimed=await store.claim(task.id);const models=new Models({db});await models.turn(claimed,[{role:'user',content:'hello'}],[],new AbortController().signal);
    assert.equal(providerCalls,1);assert.equal(bodies[0].max_output_tokens,2000);
    await store.finish(claimed,{narrative:'fixture',type:'message'});await billing.recover();
    assert.equal((await billing.summary(owner)).records[0].credits,1);
    await db.query("UPDATE ai_budgets SET created_at=now()-interval '4 seconds' WHERE owner_id=$1",[owner]);
    assert.equal((await request('/strategies/draft',{sourceJobId:task.id})).status,200);assert.equal(providerCalls,2);
    assert.equal((await request('/knowledge/draft',{conversationId:input.conversationId,mode:'full'})).status,200);assert.equal(providerCalls,2);
    await db.query("UPDATE ai_budgets SET created_at=now()-interval '4 seconds' WHERE owner_id=$1",[owner]);
    assert.equal((await request('/knowledge/draft',{conversationId:input.conversationId,mode:'summary'})).status,200);assert.equal(providerCalls,3);
    assert.equal((await request(`/admin/billing/users/${owner}`,{dailyCredits:0,disabled:true,addCredits:10},adminCookie)).status,200);
    const denied=await request('/strategies/draft',{sourceJobId:task.id});assert.equal(denied.status,403);assert.equal(providerCalls,3);
    const before=(await db.query('SELECT count(*)::int AS n FROM ai_budgets')).rows[0].n;
    const backtest=await store.submit(owner,'backtest',{symbol:'000001'},'backtest1');
    await assert.rejects(store.submit(owner,'backtest',{symbol:'000001'},'backtest2'),/已有回测/);
    await store.cancel(backtest.id,owner);await assert.rejects(store.submit(owner,'backtest',{symbol:'000001'},'backtest3'),/回测次数/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_budgets')).rows[0].n,before);
    const data=await (await request('/admin/billing',null,adminCookie)).json();assert.equal(data.records.length,3);assert.ok(data.records.every(r=>r.calls.length===1));
    const me=await (await request('/credits')).json();assert.equal(me.disabled,true);assert.equal(me.bonus,10);
    const uncertain=await billing.begin(admin,'summary','chatgpt');const call=await billing.before(uncertain,'answer','fixture');await billing.after(call.callId,null);await billing.settle(uncertain);
    assert.equal((await request(`/admin/billing/review/${uncertain}`,{costCny:0.012,note:'fixture provider bill'})).status,403);
    assert.equal((await request(`/admin/billing/review/${uncertain}`,{costCny:0.012,note:'fixture provider bill'},adminCookie)).status,200);
    assert.equal((await billing.summary(admin)).records[0].credits,2);
    assert.equal((await request(`/admin/billing/review/${uncertain}`,{costCny:0,note:'duplicate'},adminCookie)).status,409);
    assert.equal((await request('/admin/billing/settings',{...config,mode:'requests',rates:{}},adminCookie)).status,200);
    assert.equal((await request(`/admin/billing/users/${owner}`,{dailyCredits:100,disabled:false,addCredits:0},adminCookie)).status,200);
    await db.query("UPDATE ai_budgets SET created_at=now()-interval '4 seconds' WHERE owner_id=$1",[owner]);
    assert.equal((await request('/strategies/draft',{sourceJobId:task.id})).status,200);assert.equal(providerCalls,4);
    const simple=await billing.summary(owner);assert.equal(simple.mode,'requests');assert.equal(simple.records[0].credits,1);assert.equal(simple.records[0].status,'settled');
  }finally{
    server.closeAllConnections();upstream.closeAllConnections();await Promise.all([app.close(),new Promise(r=>upstream.close(r))]);pool.query=originalQuery;pool.connect=originalConnect;await db.end();await lite.close();
  }
});
