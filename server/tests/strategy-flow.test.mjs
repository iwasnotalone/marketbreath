import test from 'node:test';
import assert from 'node:assert/strict';
import {NestFactory} from '@nestjs/core';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Module} from '@nestjs/common';
import {compileStrategy} from '../modules/strategy/ai-strategy-compiler.ts';
import {chatStrategyPrompt} from '../modules/strategy/strategy-guidance.ts';
import {aiStrategyPrompt} from '../modules/strategy/ai-strategy-spec.ts';

const spec={
  name:'private strategy',symbol:'000001',assetType:'stock',
  entry:{match:'all',conditions:[{left:{kind:'field',name:'close'},op:'cross_above',right:{kind:'sma',period:20},multiplier:1}]},
  exit:{match:'any',conditions:[]},positionPct:30,stopLossPct:5,takeProfitPct:null,maxHoldingBars:10,
  timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'private rationale',
  assumptions:['private note'],unresolved:[],
};

test('authenticated draft HTTP flow: one model call, metadata only, no save or run',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'strategy-flow-'));
  Object.assign(process.env,{DATA_DIR:dir,AGENT_STACK:'sqlite',NODE_ENV:'test',
    CODEXCN_API_KEY:'offline',CODEXCN_BASE_URL:'https://model.invalid',CODEXCN_MODEL:'offline-model'});
  const {AuthModule}=await import('../modules/auth/auth.module.ts');
  const {auditUsage,authDb}=await import('../modules/auth/sqlite-session.repository.ts');
  const {AiStrategyModule}=await import('../modules/strategy/ai.controller.ts');
  class TestModule {}
  Module({imports:[AuthModule,AiStrategyModule]})(TestModule);
  const app=await NestFactory.create(TestModule,{logger:false,abortOnError:false});
  app.use(auditUsage);
  t.after(async()=>{
    await app.close();
    authDb.close();
    await rm(dir,{recursive:true,force:true});
  });
  await app.listen(0,'127.0.0.1');
  const origin=await app.getUrl();
  const headers={'Content-Type':'application/json','X-App-Request':'stock-web',origin};
  const http=globalThis.fetch;
  const post=(path,body)=>http(origin+path,{method:'POST',headers,body:JSON.stringify(body)});
  const credentials={phone:'13800000001',password:'test-only'};
  assert.equal((await post('/api/auth/register',credentials)).status,200);
  const login=await post('/api/auth/login',credentials);
  assert.equal(login.status,200);
  headers.cookie=login.headers.get('set-cookie').split(';')[0];
  const calls=[];
  let reply;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://model.invalid/responses');
    calls.push(JSON.parse(options.body).input);
    if(reply===null)return new Response(null,{status:429});
    const delta=JSON.stringify(reply);
    return new Response(`data: ${JSON.stringify({type:'response.output_text.delta',delta})}\n\ndata: {"type":"response.completed"}\n\n`);
  });
  async function draft(value,extra={},status=200){
    reply=value;
    const before=calls.length;
    const body={chat:true,description:'private prompt',modelProvider:'chatgpt',...extra};
    const response=await post('/api/ai-strategies/draft',body);
    const data=await response.json();
    assert.equal(response.status,status,data.error);
    assert.equal(calls.length,before+1);
    assert.equal(calls.at(-1)[0].content,body.chat?chatStrategyPrompt:aiStrategyPrompt);
    assert.equal(JSON.parse(calls.at(-1)[1].content).description,body.description);
    // SQLite mode now meters AI drafts like PostgreSQL; step past the 3s submit interval.
    authDb.prepare('UPDATE ai_budgets SET created_at=created_at-4000').run();
    return data;
  }
  const guidance={reason:'需要补充信息',questions:['买入条件是什么？']};
  assert.deepEqual(await draft(guidance),{guidance});
  const pending=await draft({...spec,unresolved:['卖出条件？']});
  assert.deepEqual(pending.workflow,{plan:'create',status:'needs_clarification',steps:['plan','generate','parse','clarify']});
  assert.equal(pending.model,'offline-model');
  assert.equal(pending.code,undefined);
  const revised=await draft(spec,{previousSpec:{...spec,positionPct:20}});
  assert.deepEqual(revised,{...compileStrategy(spec),model:'offline-model',workflow:{plan:'revise',status:'awaiting_confirmation',
    steps:['plan','generate','parse','validate','review','confirm'],
    review:{entryConditions:1,exitConditions:0,riskControls:2,assumptions:1,changedRules:['positionPct']}}});
  assert.match((await draft(null,{},500)).error,/HTTP 429/);
  assert.match((await draft(guidance,{chat:false},502)).error,/模型返回的规则格式无效/);
  assert.deepEqual(await draft(spec,{chat:false}),{...compileStrategy(spec),model:'offline-model'});
  assert.equal(authDb.prepare('SELECT COUNT(*) AS n FROM ai_strategy_versions').get().n,0);
  assert.deepEqual((await readdir(dir)).filter(name=>!name.startsWith('auth.sqlite')),[]);
});
