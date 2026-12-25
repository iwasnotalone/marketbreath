import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import express from 'express';

import {readFile} from 'node:fs/promises';
import {EventEmitter} from 'node:events';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import {Store} from './platform/store.mjs';
import {chunks,tokens,checkConstraints} from './platform/text.mjs';
import {Models,validateRanking} from './platform/models.mjs';
import {retrieve,execute} from './platform/pipeline.mjs';
import {publish} from './platform/broker.mjs';
import {pool,migrate} from './platform/db.mjs';
import {auditUsage} from './platform/auth.mjs';
import {Module} from '@nestjs/common';
import {importRules} from './platform/import-rules.mjs';
import {registerHooks} from 'node:module';
import {NestFactory} from '@nestjs/core';
import {ExpressAdapter} from '@nestjs/platform-express';

async function loadPostgresHttpModule(){
  // Only the HTTP modules select PostgreSQL; billing keeps its cached config.
  const auth=new URL('./modules/auth/auth.module.ts',import.meta.url).href;
  const knowledge=new URL('./modules/knowledge/knowledge.module.ts',import.meta.url).href;
  const controller=new URL('./modules/admin/admin.controller.ts',import.meta.url).href;
  const previous=process.env.AGENT_STACK;
  const hook=registerHooks({resolve(specifier,context,next){
    if(context.parentURL===knowledge && specifier==='../../platform/redis.mjs'){
      const source=`export const calls=[]; export function rateLimit(...args){calls.push(args);return calls.length<=4;}`;
      return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
    }
    const result=next(specifier,context);
    if([auth,controller,knowledge].includes(context.parentURL) && specifier==='../../platform/config.mjs'){
      return {...result,url:result.url+'?platform-admin'};
    }
    return result;
  }});
  try{
    process.env.AGENT_STACK='postgres';
    class HttpModule {}
    const {researchRouter,errors}=await import('./platform/bootstrap.mjs');
    Module({imports:[(await import(auth)).AuthModule,(await import(controller)).AdminModule,(await import('./modules/research/research.module.ts')).ResearchModule]})(HttpModule);
    return {HttpModule,researchRouter,errors};
  }finally{
    hook.deregister();
    if(previous===undefined)delete process.env.AGENT_STACK;
    else process.env.AGENT_STACK=previous;
  }
}

test('legacy vector database upgrades without losing rules or vectors',{timeout:60000},async()=>{
  const lite=new PGlite({extensions:{vector}});await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1});
  try{
    await db.query('CREATE EXTENSION vector');
    await db.query(await readFile(new URL('./platform/schema.sql',import.meta.url),'utf8'));
    await db.query(`ALTER TABLE knowledge_versions DROP COLUMN retrieval_method, DROP COLUMN tokenizer_version,
      ADD COLUMN embedding_model text NOT NULL,ADD COLUMN embedding_revision text NOT NULL,ADD COLUMN dimensions integer NOT NULL;
      ALTER TABLE knowledge_chunks ADD COLUMN embedding vector NOT NULL;`);
    const owner=randomUUID(),base=randomUUID(),version=randomUUID(),chunk=randomUUID();
    await db.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)',[owner,'13800000009','legacy']);
    await db.query('INSERT INTO knowledge_bases(id,owner_id,title,active_version,latest_version) VALUES($1,$2,$3,$4,$4)',[base,owner,'legacy',version]);
    await db.query("INSERT INTO knowledge_versions(id,base_id,number,content,status,embedding_model,embedding_revision,dimensions,chunk_version) VALUES($1,$2,1,'不追高','ready','legacy-model','1',2,'paragraph-800-v1')",[version,base]);
    await db.query("INSERT INTO knowledge_chunks(id,version_id,ordinal,content,search,embedding) VALUES($1,$2,0,'不追高',to_tsvector('simple',$3),'[1,0]'::vector)",[chunk,version,tokens('不追高').join(' ')]);
    await migrate(db);await migrate(db);
    assert.equal((await db.query('SELECT embedding::text FROM knowledge_chunks WHERE id=$1',[chunk])).rows[0].embedding,'[1,0]');
    const store=new Store(db);const saved=await store.saveKnowledge(owner,{baseId:base,title:'keyword',content:'退出条件'});
    await execute(await store.claim(saved.task.id),new AbortController().signal,{db,taskStore:store,models:{},send:async()=>{}});
    assert.equal((await db.query('SELECT embedding FROM knowledge_chunks WHERE version_id=$1',[saved.versionId])).rows[0].embedding,null);
    assert.equal((await db.query('SELECT active_version FROM knowledge_bases WHERE id=$1',[base])).rows[0].active_version,saved.versionId);
  }finally{await db.end();await lite.close();}
});

test('Chinese splitting and mandatory constraint checks',()=>{
  assert.ok(tokens('300308 不追高，买入前必须有退出条件').includes('300308'));
  const parts=chunks('不追高\n'+ '规则'.repeat(1000));assert.ok(parts.every(p=>p.length<=800));assert.equal(parts.join(''),'不追高'+'规则'.repeat(1000));
  const checks=checkConstraints({maxPositionPct:10,requireExit:true,noLossAveraging:true},{plan:{shares:1000,entryCap:20}},{capital:100000});assert.deepEqual(checks.map(x=>x.status),['blocked','blocked','unknown']);
  assert.throws(()=>validateRanking([{index:0,relevance_score:1},{index:0,relevance_score:2}],2));
});
test('publisher waits for confirms and rejects unroutable deliveries',async()=>{
  const channel=new EventEmitter();channel.publish=(_exchange,_route,_body,properties,callback)=>{queueMicrotask(()=>{channel.emit('return',{properties});callback();});};
  await assert.rejects(()=>publish(channel,{id:randomUUID(),kind:'index',trace_id:'a'.repeat(32)},randomUUID()),/unroutable/);
  channel.publish=(_e,_r,_b,properties,callback)=>{assert.equal(properties.persistent,true);assert.equal(properties.mandatory,true);queueMicrotask(()=>callback());};
  await publish(channel,{id:randomUUID(),kind:'index'},randomUUID());assert.equal(channel.listenerCount('return'),0);
});
test('Plain PostgreSQL keyword retrieval, isolation and recovery',{timeout:60000},async t=>{
  const lite=new PGlite();await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1});const store=new Store(db);
  try{
    await migrate(db);await migrate(db);
    assert.equal((await db.query("SELECT 1 FROM pg_extension WHERE extname='vector'")).rowCount,0);
    const alice=randomUUID(),bob=randomUUID();
    await db.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3),($4,$5,$6)',[alice,'13800000001','Alice',bob,'13800000002','Bob']);
    let saved;
    await t.test('local rule import preserves versions and creates index outbox only once',async()=>{
      const base={id:randomUUID(),owner_id:alice,title:'本地规则',created_at:new Date().toISOString()};
      const versions=[1,2].map(number=>({id:randomUUID(),base_id:base.id,number,content:'不追高 v'+number,constraints_json:'{"requireExit":true}',created_at:base.created_at}));
      await store.tx(c=>importRules(c,[base],versions));await store.tx(c=>importRules(c,[base],versions));
      assert.equal((await db.query('SELECT latest_version FROM knowledge_bases WHERE id=$1',[base.id])).rows[0].latest_version,versions[1].id);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM agent_tasks WHERE input->>'baseId'=$1",[base.id])).rows[0].n,2);
      // Remove only this fixture so subsequent transaction-count assertions remain isolated.
      await db.query("DELETE FROM task_outbox WHERE task_id IN (SELECT id FROM agent_tasks WHERE input->>'baseId'=$1)",[base.id]);
      await db.query("DELETE FROM agent_tasks WHERE input->>'baseId'=$1",[base.id]);
    });
    await t.test('knowledge save atomically creates version, task and outbox',async()=>{
      saved=await store.saveKnowledge(alice,{title:'低吸',content:'不追高。买入前必须有退出条件。'});
      assert.equal((await db.query('SELECT count(*)::int AS n FROM task_outbox')).rows[0].n,1);
      await assert.rejects(()=>store.saveKnowledge(bob,{baseId:saved.baseId,title:'stolen',content:'hijack'}),/不存在/);
      assert.equal(await store.get(saved.task.id,bob),undefined);
      await assert.rejects(()=>store.tx(async client=>{await store.task(client,alice,'backtest',{symbol:'000001'});throw Error('rollback');}),/rollback/);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM task_outbox')).rows[0].n,1);
    });
    await t.test('duplicate claims, cancellation and stale completion are fenced',async()=>{
      const task=await store.claim(saved.task.id);assert.ok(task);assert.equal(await store.claim(task.id),null);
      await store.cancel(task.id,alice);await assert.rejects(()=>store.finish(task,{ok:true}),/停止/);
      assert.equal(await store.fail(task,Error('cancel')),'cancelled');
      await assert.rejects(()=>store.finish(task,{ok:true}),/停止/);
      await store.recover();assert.equal((await db.query('SELECT status FROM knowledge_versions WHERE id=$1',[saved.versionId])).rows[0].status,'cancelled');
    });
    await t.test('keyword retrieval filters owner/base/version before optional reranking',async()=>{
      const v=(await db.query('SELECT * FROM knowledge_versions WHERE id=$1',[saved.versionId])).rows[0];
      await db.query("UPDATE knowledge_versions SET status='ready' WHERE id=$1",[v.id]);await db.query('UPDATE knowledge_bases SET active_version=$2 WHERE id=$1',[saved.baseId,v.id]);
      const other=await store.saveKnowledge(bob,{title:'秘密',content:'不追高，私密规则'});await db.query("UPDATE knowledge_versions SET status='ready' WHERE id=$1",[other.versionId]);
      for(const version of [v.id,other.versionId])await db.query("INSERT INTO knowledge_chunks(id,version_id,ordinal,content,search) VALUES($1,$2,0,$3,to_tsvector('simple',$4))",[randomUUID(),version,version===v.id?'不追高。买入前必须有退出条件。':'其他用户的秘密规则',tokens('不追高 退出 条件').join(' ')]);
      const task=await store.submit(alice,'analysis',{conversationId:randomUUID(),question:'不追高，有哪些退出条件？',baseId:saved.baseId},'query1');const claimed=await store.claim(task.id);
      const models={embed:()=>assert.fail('Embedding must not be called'),rerank:async(_task,_question,candidates)=>{assert.equal(candidates.length,1);assert.ok(!candidates[0].content.includes('秘密'));return [{index:0,relevance_score:0.99}];}};
      const result=await retrieve(claimed,v,models,new AbortController().signal,db,{rerank:true});assert.equal(result.selected.length,1);assert.equal(result.lexical.length,1);assert.equal(result.filters.ownerId,alice);assert.equal(result.method,'keyword');
      await assert.rejects(()=>retrieve({...claimed,owner_id:bob},v,models,new AbortController().signal,db),/不存在/);
      await assert.rejects(()=>retrieve({...claimed,input:{...claimed.input,baseId:other.baseId}},v,models,new AbortController().signal,db),/不存在/);
      const noModels={rerank:()=>assert.fail('No model calls for keyword sorting')};
      const normal=await retrieve(claimed,v,noModels,new AbortController().signal,db,{rerank:false});assert.equal(normal.rankingMethod,'postgres');
      for(const question of ['量子纠缠','!!!']){const empty=await retrieve({...claimed,input:{...claimed.input,question}},v,noModels,new AbortController().signal,db,{rerank:true});assert.equal(empty.noMatch,true);assert.deepEqual(empty.selected,[]);}
      const punctuation=await retrieve({...claimed,input:{...claimed.input,question:"don't | ' : \\"}},v,noModels,new AbortController().signal,db,{rerank:false});assert.equal(punctuation.noMatch,true);
      await store.finish(claimed,{narrative:'[R1]'});
      const v2=await store.saveKnowledge(alice,{baseId:saved.baseId,title:'低吸',content:'新规则'});
      const duplicate=await store.submit(alice,'analysis',{baseId:saved.baseId,question:'不追高，有哪些退出条件？',conversationId:task.input.conversationId},'query1');assert.equal(duplicate.id,task.id);assert.equal(duplicate.input.versionId,v.id);
      assert.equal((await db.query('SELECT active_version FROM knowledge_bases WHERE id=$1',[saved.baseId])).rows[0].active_version,v.id);assert.notEqual(v2.versionId,v.id);
    });
    await t.test('unknown model outcomes require review, not automatic retry',async()=>{
      const task=await store.tx(c=>store.task(c,alice,'backtest',{}));const claimed=await store.claim(task.id);
      const models=new Models({db});await assert.rejects(()=>models.call(claimed,'answer','test',async()=>{throw Error('connection reset');}),/connection reset/);
      assert.equal(await store.fail(claimed,Object.assign(Error('retry'),{retryable:true})),'needs_review');
      const state=await store.get(task.id,alice);assert.equal(state.status,'needs_review');assert.equal((await db.query('SELECT count(*)::int AS n FROM task_outbox WHERE task_id=$1',[task.id])).rows[0].n,1);
    });
    await t.test('index completion cannot roll active version backwards; full analysis pins evidence and blocks unknown constraints',async()=>{
      const older=await store.saveKnowledge(alice,{title:'完整链路',content:'不追高，入场前必须设置止损。',constraints:{requireExit:true}});
      const newer=await store.saveKnowledge(alice,{baseId:older.baseId,title:'完整链路',content:'禁止亏损加仓。',constraints:{noLossAveraging:true}});
      const events=[];
      const deps={db,taskStore:store,send:async(_t,type,payload)=>events.push({type,payload}),models:{embed:()=>assert.fail('Indexing must not call Embedding'),rerank:()=>assert.fail('Rerank is disabled by default'),answer:async(_t,messages,_s,onToken)=>{const input=JSON.parse(messages.at(-1).content);assert.equal(input.computedFacts.plan.shares,0);assert.equal(input.constraintChecks[0].status,'unknown');await onToken('规则 [R1]');return '规则 [R1]：无法验证是否属于亏损加仓，请先补充持仓。';}},compute:async()=>({type:'analysis',checks:[],plan:{shares:100,entryCap:10,stopReference:9,invalidation:'跌破止损退出'},chart:[],metrics:{close:10}})};
      const signal=new AbortController().signal;
      await execute(await store.claim(newer.task.id),signal,deps);await execute(await store.claim(older.task.id),signal,deps);
      assert.equal((await db.query('SELECT active_version FROM knowledge_bases WHERE id=$1',[older.baseId])).rows[0].active_version,newer.versionId);
      const task=await store.submit(alice,'analysis',{question:'亏损加仓',conversationId:randomUUID(),baseId:older.baseId,capital:100000},'full-path');
      await execute(await store.claim(task.id),signal,deps);const result=(await store.get(task.id,alice)).result;
      assert.equal(result.ruleVersion.id,newer.versionId);assert.equal(result.references.length,1);assert.equal(result.plan.shares,0);assert.equal(result.originalPlan.shares,100);assert.ok(events.some(e=>e.type==='token'));
      assert.equal((await db.query('SELECT count(*)::int AS n FROM model_calls WHERE task_id=$1',[newer.task.id])).rows[0].n,0);
      const noMatch=await store.submit(alice,'analysis',{question:'量子纠缠',conversationId:randomUUID(),baseId:older.baseId,capital:100000},'no-match');
      const emptyDeps={...deps,models:{...deps.models,answer:async(_t,messages)=>{const context=JSON.parse(messages.at(-1).content);assert.equal(context.retrieval.noMatch,true);assert.deepEqual(context.references,[]);assert.equal(context.constraintChecks[0].status,'unknown');return '未匹配到相关规则片段。';}}};
      await execute(await store.claim(noMatch.id),signal,emptyDeps);
      const emptyResult=(await store.get(noMatch.id,alice)).result;assert.equal(emptyResult.references.length,0);assert.match(emptyResult.evidenceNotice,/未匹配/);
    });
    await t.test('expired pre-model execution retries with new attempt and fences old result',async()=>{
      const task=await store.tx(c=>store.task(c,alice,'backtest',{}));const first=await store.claim(task.id);
      await db.query("UPDATE agent_tasks SET lease_until=now()-interval '1 minute' WHERE id=$1",[task.id]);await store.recover();assert.equal((await store.get(task.id,alice)).status,'queued');
      const second=await store.claim(task.id);assert.notEqual(second.attempt_id,first.attempt_id);await assert.rejects(()=>store.finish(first,{bad:true}),/停止/);await store.finish(second,{ok:true});assert.equal((await store.get(task.id,alice)).result.ok,true);
    });
    await t.test('hosted adapter payloads, usage and explicit 429 rejection are recorded',async()=>{
      const names=['RERANK_API_KEY','RERANK_URL','RERANK_FORMAT'];const before=Object.fromEntries(names.map(n=>[n,process.env[n]]));
      const task=await store.tx(c=>store.task(c,alice,'backtest',{}));const claimed=await store.claim(task.id);
      try{
        Object.assign(process.env,{RERANK_API_KEY:'test-only',RERANK_URL:'https://example.invalid/rerank',RERANK_FORMAT:'dashscope'});
        const models=new Models({db,fetcher:async(_url,options)=>{const body=JSON.parse(options.body);assert.equal(options.headers.Authorization,'Bearer test-only');assert.deepEqual(body.input.documents,['不追高']);return Response.json({output:{results:[{index:0,relevance_score:0.9}]},usage:{total_tokens:3}});}});
        assert.equal((await models.rerank(claimed,'能不能追',[{content:'不追高'}],new AbortController().signal))[0].index,0);
        models.fetcher=async()=>new Response('',{status:429});await assert.rejects(()=>models.rerank(claimed,'能不能追',[{content:'不追高'}],new AbortController().signal),e=>e.definitive&&e.retryable);
        const calls=(await db.query('SELECT status,usage FROM model_calls WHERE task_id=$1 ORDER BY started_at',[task.id])).rows;assert.equal(calls[0].usage.total_tokens,3);assert.deepEqual(calls.map(x=>x.status),['completed','rejected']);
        await store.finish(claimed,{ok:true});
      }finally{for(const name of names){if(before[name]===undefined)delete process.env[name];else process.env[name]=before[name];}}
    });
    await t.test('PostgreSQL HTTP authentication, owner checks and admin guards',async http=>{
      const {HttpModule,researchRouter,errors}=await loadPostgresHttpModule();
      http.mock.method(pool,'query',db.query.bind(db));
      http.mock.method(pool,'connect',db.connect.bind(db));
      const token=randomBytes(32).toString('hex');await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[createHash('sha256').update(token).digest('hex'),bob]);
      const app=express();app.use(auditUsage);app.use(express.json());app.use('/research',researchRouter);
      app.use(errors);
      const nest=await NestFactory.create(HttpModule,new ExpressAdapter(app),{logger:false,abortOnError:false});
      http.after(()=>nest.close());
      await nest.listen(0,'127.0.0.1');
      const url=await nest.getUrl();const headers={Cookie:'stock_session='+token};
      {
        assert.equal((await fetch(url+'/research/jobs?kind=analysis')).status,401);
        assert.equal((await (await fetch(url+'/api/auth/me',{headers})).json()).user.id,bob);
        assert.equal((await fetch(url+'/api/knowledge',{headers})).status,200);
        const denied=await fetch(url+'/api/knowledge/'+saved.baseId,{headers});
        assert.equal(denied.status,404);assert.deepEqual(await denied.json(),{error:'知识库不存在'});
        const submit=(suffix,body)=>fetch(url+'/api/knowledge'+suffix,{method:'POST',headers:{...headers,'Content-Type':'application/json','X-App-Request':'stock-web'},body:JSON.stringify(body)});
        assert.equal((await submit('',{})).status,400);
        const created=await submit('',{title:'HTTP',content:'Exit'});
        assert.equal(created.status,202);
        const rule=await created.json();assert.equal(rule.task.kind,'index');
        assert.equal((await submit('/'+rule.baseId+'/state',{enabled:false})).status,200);
        assert.equal((await submit('/'+rule.baseId+'/delete',{})).status,200);
        assert.equal((await submit('',{})).status,429);
        for(const suffix of ['','/debug','/events'])assert.equal((await fetch(url+'/research/jobs/'+saved.task.id+suffix,{headers})).status,404);
        assert.equal((await fetch(url+'/research/jobs/not-a-uuid',{headers})).status,400);
        assert.equal((await fetch(url+'/api/admin/runtime',{headers})).status,403);
        await db.query("UPDATE app_users SET role='admin' WHERE id=$1",[bob]);assert.equal((await fetch(url+'/api/admin/runtime',{headers})).status,200);
        assert.equal((await fetch(url+'/api/admin/runtime/'+saved.task.id,{headers})).status,200);
      }
    });
  }finally{await db.end();await lite.close();}
});
