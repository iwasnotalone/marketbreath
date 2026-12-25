import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import {Store} from './platform/store.mjs';
import {execute} from './platform/pipeline.mjs';
import {migrate} from './platform/db.mjs';

async function setup(t){
  const lite=new PGlite();await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1});
  t.after(async()=>{await db.end();await lite.close();});
  await migrate(db);await migrate(db);
  const alice=randomUUID(),bob=randomUUID();
  await db.query("INSERT INTO app_users(id,phone,nickname) VALUES($1,'1','Alice'),($2,'2','Bob')",[alice,bob]);
  return {db,alice,bob,taskStore:new Store(db),send:async()=>{}};
}

const retry=()=>Object.assign(Error('worker interrupted'),{retryable:true});
const signal=new AbortController().signal;
const answer={calls:[],continuation:[],text:'完成'};
const request={calls:[{id:'one',name:'find_stock',arguments:'{"query":"浦发"}'}],continuation:[{role:'assistant',content:null,reasoning_content:'private',tool_calls:[{id:'one',type:'function',function:{name:'find_stock',arguments:'{"query":"浦发"}'}}]}]};

test('Postgres graph retries',{timeout:60000},async t=>{
  process.env.RESEARCH_AGENT_ENGINE='langgraph';
  const deps=await setup(t),{db,alice,bob,taskStore:store}=deps;
  async function start(){
    const row=await store.submit(alice,'analysis',{conversationId:randomUUID(),question:'查股票',agentTools:true});
    return store.claim(row.id);
  }
  const snapshot=async task=>(await db.query('SELECT * FROM research_graph_state WHERE task_id=$1',[task.id])).rows[0];
  const expire=async task=>{
    await db.query("UPDATE agent_tasks SET lease_until=now()-interval '1 minute' WHERE id=$1",[task.id]);
    await store.recover();return store.claim(task.id);
  };
  await t.test('tools checkpoint restores history, records and budget; terminal node is not billed again',async()=>{
    let turns=0,computes=0;
    const task=await start();
    const opts={...deps,compute:async()=>{computes++;return {symbol:'600000'};},models:{turn:async(_,history)=>{
      turns++;
      if(turns===1)return request;
      if(turns===2)throw Object.assign(retry(),{definitive:true});
      assert.equal(history.at(-1).role,'tool');return answer;
    }}};
    await assert.rejects(execute(task,signal,opts),/interrupted/);
    const saved=await snapshot(task);
    assert.equal(saved.state.count,1);assert.equal(saved.state.round,1);
    assert.doesNotMatch(JSON.stringify(saved),/private|reasoning_content/);
    assert.equal(await store.fail(task,retry()),'queued');
    const second=await store.claim(task.id);
    await assert.rejects(execute(task,signal,opts),/租约/);
    await assert.rejects(execute({...second,owner_id:bob},signal,opts),/租约/);
    await assert.rejects(execute(second,signal,{...opts,send:async(_,type)=>{if(type==='token')throw retry();}}),/interrupted/);
    const third=await expire(second);await execute(third,signal,opts);
    assert.equal(turns,3);assert.equal(computes,1);assert.equal(await snapshot(task),undefined);
    assert.equal((await store.get(task.id,alice)).result.toolCalls[0].result.symbol,'600000');
  });
  await t.test('completed charge followed by death before snapshot requires review',async()=>{
    const task=await start();
    await assert.rejects(execute(task,signal,{...deps,models:{turn:async()=>{
      await db.query("INSERT INTO model_calls(id,task_id,attempt_id,kind,model,status) VALUES($1,$2,$3,'agent','mock','completed')",[randomUUID(),task.id,task.attempt_id]);
      throw retry();
    }}}),/interrupted/);
    assert.equal(await expire(task),null);assert.equal((await store.get(task.id,alice)).status,'needs_review');
    assert.equal(await snapshot(task),undefined);
  });
  await t.test('changed memory cannot replay a billed graph',async()=>{
    const task=await start();let turns=0;
    const opts={...deps,models:{turn:async()=>{turns++;return answer;}},send:async(_,type)=>{if(type==='token')throw retry();}};
    await assert.rejects(execute(task,signal,opts),/interrupted/);
    const second=await expire(task);
    await db.query("INSERT INTO research_memory(owner_id,body) VALUES($1,'新偏好')",[alice]);
    await assert.rejects(execute(second,signal,opts),error=>error.uncertain===true);
    assert.equal(turns,1);
  });
  await t.test('definitive preflight failure clears pending so the task can retry',async()=>{
    const task=await start();
    const opts={...deps,models:{turn:async()=>{throw Object.assign(retry(),{definitive:true,message:'额度不可用'});}}};
    await assert.rejects(execute(task,signal,opts),/额度不可用/);
    assert.equal((await snapshot(task)).pending,false);
    assert.equal(await store.fail(task,Object.assign(retry(),{definitive:true})),'queued');
  });
  await t.test('tool calls beyond budget keep a valid checkpoint',async()=>{
    const task=await start();let turns=0;
    const batch={calls:Array.from({length:9},(_,i)=>({id:'c'+i,name:'find_stock',arguments:'{"query":"浦发"}'})),continuation:[]};
    const opts={...deps,compute:async()=>({symbol:'600000'}),models:{turn:async()=>(++turns===1?batch:answer)}};
    await execute(task,signal,opts);
    const result=(await store.get(task.id,alice)).result;
    assert.equal(result.toolCalls.length,9);
    assert.match(result.toolCalls[8].error,/上限/);
    assert.equal(await snapshot(task),undefined);
  });
});

test('middleware and checkpoint limits reserve the final round and cap calls',async()=>{
  const legacy=await import('./agent-middleware.mjs');
  const tools=await import('./agent/middleware/tools.ts');
  const {MAX_ROUNDS,MAX_CALLS}=await import('./agent/state/limits.ts');
  assert.deepEqual([MAX_ROUNDS,MAX_CALLS],[7,8]);
  for(const key of Object.keys(tools))assert.equal(legacy[key],tools[key]);
  assert.ok(tools.availableTools({round:MAX_ROUNDS-2,count:MAX_CALLS-1}).length);
  assert.deepEqual(tools.availableTools({round:MAX_ROUNDS-1,count:0}),[]);
  assert.deepEqual(tools.availableTools({round:0,count:MAX_CALLS}),[]);
});
