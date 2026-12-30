import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import pg from 'pg';
import {compileStrategy} from '../ai-strategy-compiler.ts';
import {aiSpecSchema,aiRunConfigSchema} from '../ai-strategy-spec.ts';

test('fixed cash budgets validate independently of strategy percentages and preserve legacy inputs',()=>{
  const config={start:'2026-01-01',end:'2026-02-01',capital:100000,commissionBps:3,minCommission:5,stampTaxBps:5,slippageBps:5,volumeLimitPct:1};
  assert.equal(aiRunConfigSchema.parse(config).sizingMode,'equity_pct');
  assert.equal(aiRunConfigSchema.parse({...config,sizingMode:'fixed_amount',fixedBuyAmount:20000}).fixedBuyAmount,20000);
  for(const fixedBuyAmount of [undefined,0,-1,100001])assert.equal(aiRunConfigSchema.safeParse({...config,sizingMode:'fixed_amount',fixedBuyAmount}).success,false);
});

const spec={name:'Breakout',symbol:'000001',entry:{match:'all',conditions:[{left:{kind:'field',name:'close'},op:'cross_above',right:{kind:'sma',period:20},multiplier:1}]},exit:{match:'any',conditions:[]},positionPct:30,stopLossPct:5,takeProfitPct:null,maxHoldingBars:10,timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'Test',assumptions:[],unresolved:[]};
test('asset identities distinguish indices from stocks and reject OTC and exchange mismatches',()=>{
  for(const [assetType,exchange,symbol] of [['stock','sz','300750'],['stock','sh','688981'],['index','sh','000001'],['index','sz','399006'],['etf','sh','510300'],['etf','sz','159915'],['lof','sz','161725'],['lof','sh','501018']])assert.ok(compileStrategy({...spec,assetType,exchange,symbol}).codeHash);
  for(const input of [{assetType:'index'}, {assetType:'index',exchange:'sz'}, {assetType:'etf',symbol:'000001'}, {assetType:'lof',symbol:'000001'}, {symbol:'688981',exchange:'sz'}, {symbol:'689009'}, {assetType:'otc',symbol:'000001'}])assert.equal(aiSpecSchema.safeParse({...spec,...input}).success,false);
  assert.notEqual(compileStrategy(spec).codeHash,compileStrategy({...spec,assetType:'index',exchange:'sh'}).codeHash);
});
test('compiler rejects unsupported executable inputs and unresolved rules',()=>{
  const one=compileStrategy(spec),two=compileStrategy({...spec});assert.equal(one.codeHash,two.codeHash);
  assert.ok(one.code.includes('class GeneratedStrategy'));
  assert.throws(()=>compileStrategy({...spec,unresolved:['intraday stop']}),/intraday stop/);
  assert.equal(aiSpecSchema.safeParse({...spec,code:'import os'}).success,false);
  assert.equal(aiSpecSchema.safeParse({...spec,entry:{match:'all',conditions:[{left:{kind:'python',value:'exec()'},op:'gt',right:{kind:'constant',value:0}}]}}).success,false);
  assert.equal(aiSpecSchema.safeParse({...spec,positionPct:100}).success,true);
  assert.equal(aiSpecSchema.safeParse({...spec,positionPct:101}).success,false);
  assert.throws(()=>compileStrategy({...spec,entry:{match:'all',conditions:[]}}));
  assert.ok(compileStrategy({...spec,name:'"\n__import__("os").system("bad")'}).code.includes('base64.b64decode'));
});
test('rising MA10/20/60, full investment and rule-only exit remain executable',()=>{
  const slopes=[10,20,60].map(period=>({left:{kind:'sma',period},op:'gt',right:{kind:'sma',period,lag:1},multiplier:1}));
  const input={...spec,positionPct:100,entry:{match:'all',conditions:slopes},exit:{match:'any',conditions:[{left:{kind:'field',name:'close'},op:'lt',right:{kind:'sma',period:10},multiplier:1}]},stopLossPct:null,takeProfitPct:null,maxHoldingBars:null,unresolved:['\\','  ']};
  const built=compileStrategy(input);assert.equal(built.spec.positionPct,100);assert.equal(built.spec.entry.conditions.length,3);assert.deepEqual(built.spec.unresolved,[]);
  assert.throws(()=>compileStrategy({...input,exit:{match:'any',conditions:[]}}));
  for(const lag of [-1,1.5,21])assert.equal(aiSpecSchema.safeParse({...input,entry:{match:'all',conditions:[{...slopes[0],right:{kind:'sma',period:10,lag}}]}}).success,false);
});

test('AI version routes use model billing, isolate owners and pin server compiled snapshots',{timeout:60000},async()=>{
  process.env.AGENT_STACK='postgres';process.env.CODEXCN_MODEL='test-ai';process.env.CODEXCN_API_KEY='test-only';
  const {pool,migrate}=await import('../../../platform/db.mjs');
  const lite=new PGlite();await lite.waitReady;const db=new pg.Pool({...createPgConfig(lite),max:1});
  const originalQuery=pool.query,originalConnect=pool.connect;pool.query=db.query.bind(db);pool.connect=db.connect.bind(db);
  const upstream=express();upstream.use(express.json());let calls=0,reply=spec,input;
  upstream.post('/responses',(req,res)=>{calls++;input=req.body.input;assert.match(req.body.input[0].content,/unresolved/);res.type('text/event-stream').end('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(reply)}]}]}})+'\n\n');});
  const provider=upstream.listen(0,'127.0.0.1');await once(provider,'listening');process.env.CODEXCN_BASE_URL=`http://127.0.0.1:${provider.address().port}`;
  let app;
  try{
    await migrate(db);
    const {NestFactory}=await import('@nestjs/core');
    const {AiStrategyModule}=await import('../ai.controller.ts');
    const {resolveAiSnapshot}=await import('../../backtest/ai-snapshot.ts');
    app=await NestFactory.create(AiStrategyModule,{logger:false,abortOnError:false});
    const server=await app.listen(0,'127.0.0.1');
    const owners=[];
    const base=`http://127.0.0.1:${server.address().port}`;const cookies=[];
    for(let i=0;i<2;i++){const id=randomUUID(),token=randomBytes(32).toString('hex');await db.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)',[id,`1387777000${i}`,'test']);await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex'),id]);owners.push(id);cookies.push('stock_session='+token);}
    const request=(url,body,owner=0)=>fetch(base+url,{method:body?'POST':'GET',headers:{Cookie:cookies[owner]||'','Content-Type':'application/json','X-App-Request':'stock-web'},...(body?{body:JSON.stringify(body)}:{})});
    assert.equal((await request('/api/ai-strategies',null,2)).status,401);
    const draft=await request('/api/ai-strategies/draft',{description:'000001 breakout',modelProvider:'chatgpt'});assert.equal(draft.status,200);assert.equal((await draft.json()).spec.name,spec.name);assert.equal(calls,1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_budgets')).rows[0].n,1);
    const chat={description:'突破',modelProvider:'chatgpt',chat:true};
    reply={reason:'缺少标的',questions:['交易哪只股票？']};
    const sendChat=async()=>{
      // Advance the fixture past the per-user submission cooldown.
      await db.query("UPDATE ai_budgets SET created_at=now()-interval '5 seconds'");
      return request('/api/ai-strategies/draft',chat);
    };
    const ask=await sendChat();
    assert.equal(ask.status,200);
    assert.deepEqual(await ask.json(),{guidance:reply});
    assert.match(input[0].content,/questions/);
    assert.deepEqual(JSON.parse(input[1].content),{description:'突破',modelProvider:'chatgpt'});
    assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_budgets')).rows[0].n,2);
    reply={...spec,unresolved:['分钟线']};
    const blocked=await (await sendChat()).json();
    assert.deepEqual(blocked.spec.unresolved,reply.unresolved);
    assert.ok(!blocked.code);
    reply=spec;
    const ready=await (await sendChat()).json();
    assert.equal(ready.spec.name,spec.name);
    assert.ok(ready.code);

    assert.equal((await request('/api/ai-strategies/versions',{spec:{...spec,unresolved:['unsupported']},description:'test',modelProvider:'chatgpt'})).status,400);
    const saved=await request('/api/ai-strategies/versions',{spec,description:'test',modelProvider:'chatgpt'});assert.equal(saved.status,201);const version=await saved.json();
    assert.equal((await request('/api/ai-strategies',null,1)).status,200);assert.equal((await (await request('/api/ai-strategies',null,1)).json()).versions.length,0);
    assert.equal((await request(`/api/ai-strategies/versions/${version.id}/script`,null,1)).status,404);
    assert.equal(await (await request(`/api/ai-strategies/versions/${version.id}/script`)).text(),version.code);
    assert.equal((await request('/api/ai-strategies/versions',{spec,description:'test',modelProvider:'chatgpt',parentId:version.id},1)).status,404);
    const config={strategyType:'ai',aiVersionId:version.id,start:'2026-10-01',end:'2026-12-01',capital:100000,commissionBps:3,minCommission:5,stampTaxBps:5,slippageBps:5,volumeLimitPct:1};
    const other={strategyType:'other'};
    assert.equal(await resolveAiSnapshot(other,owners[0]),other);
    await assert.rejects(resolveAiSnapshot(config,owners[1]),{status:404});
    await assert.rejects(resolveAiSnapshot({...config,code:'malicious'},owners[0]),{status:400});
    await assert.rejects(resolveAiSnapshot({...config,spec:{...spec,symbol:'600000'}},owners[0]),{status:400});
    const snapshot=await resolveAiSnapshot(Object.freeze(config),owners[0]);assert.equal(snapshot.codeHash,version.codeHash);assert.equal(snapshot.spec.symbol,'000001');
    const {BacktestSubmissionService}=await import('../../backtest/submission.service.ts');
    const service=new BacktestSubmissionService();
    const submitted=[];
    service.repository={submit:async (owner,input)=>submitted.push({owner,input})};
    const fixed={...config,start:'2026-09-30',end:'2026-12-30',fundSettlement:'t1',fundLimitPct:10,sizingMode:'fixed_amount',fixedBuyAmount:100000};
    await assert.doesNotReject(service.submit(owners[0],fixed));
    await service.submit(owners[0],config);
    assert.deepEqual(submitted[0],{owner:owners[0],input:{...snapshot,...fixed}});
    assert.deepEqual(submitted[1].input,snapshot);
    await assert.rejects(service.submit(owners[1],fixed),{status:404});
    await assert.rejects(service.submit(owners[0],{...fixed,fixedBuyAmount:100001}),{status:400});
    await assert.rejects(service.submit(owners[0],{...fixed,spec:snapshot.spec}),{status:400});
    assert.equal(submitted.length,2);
    const revised=await (await request('/api/ai-strategies/versions',{spec:{...spec,positionPct:20},description:'change',modelProvider:'chatgpt',parentId:version.id})).json();assert.notEqual(revised.codeHash,version.codeHash);
    assert.equal((await resolveAiSnapshot(config,owners[0])).spec.positionPct,30);
    assert.equal((await request(`/api/ai-strategies/runs/${randomUUID()}/bundle`)).status,404);
  }finally{await app?.close();provider.closeAllConnections();await new Promise(r=>provider.close(r));pool.query=originalQuery;pool.connect=originalConnect;await db.end();await lite.close();}
});