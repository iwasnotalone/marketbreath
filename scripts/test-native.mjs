import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
dotenv.config({path:path.resolve(import.meta.dirname,'../.env.native.local'),override:true,quiet:true});
const {pool}=await import('../server/platform/db.mjs');
const {connectBroker,publish}=await import('../server/platform/broker.mjs');
const {cache,redis}=await import('../server/platform/redis.mjs');
const {store}=await import('../server/platform/store.mjs');
const {retrieve}=await import('../server/platform/pipeline.mjs');
const {Models}=await import('../server/platform/models.mjs');
const base=process.env.NATIVE_TEST_URL||'http://127.0.0.1:3001';
const asOf=process.env.NATIVE_TEST_DATE||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const startDate=new Date(asOf+'T12:00:00+08:00');startDate.setUTCDate(startDate.getUTCDate()-59);
const report={startedAt:new Date().toISOString(),base,checks:[],tasks:[]};
let broker;
const actor=randomUUID(),token=randomBytes(32).toString('hex');
async function call(endpoint,body){const response=await fetch(base+endpoint,{method:body===undefined?'GET':'POST',headers:{Cookie:'stock_session='+token,...(body===undefined?{}:{'Content-Type':'application/json','X-App-Request':'stock-web'})},body:body===undefined?undefined:JSON.stringify(body)});const json=await response.json();assert.ok(response.ok,endpoint+': '+(json.error||response.status));return json;}
async function waitTask(id){const deadline=Date.now()+240000;while(Date.now()<deadline){const task=await call('/api/research/jobs/'+id);if(['completed','failed','cancelled','needs_review'].includes(task.status))return task;await delay(500);}throw Error('Task timed out: '+id);}
function pass(name,detail={}){report.checks.push({name,...detail});console.log(JSON.stringify({pass:name,...detail}));}
try{
  assert.equal((await fetch(base+'/api/ready')).status,200);
  await pool.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)',[actor,'test-'+actor,'真实联调验证']);
  await pool.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 minutes')",[createHash('sha256').update(token).digest('hex'),actor]);
  const cap=await call('/api/research/capabilities');assert.equal(cap.stack,'postgres');assert.equal(cap.retrievalMethod,'keyword');pass('PostgreSQL API ready');
  broker=await connectBroker();
  const saved=await call('/api/knowledge',{title:'真实联调：低吸规则',content:'不追高。\n买入前必须明确退出条件。\n单笔仓位上限为 15%。',constraints:{requireExit:true,maxPositionPct:15}});
  const indexed=await waitTask(saved.task.id);assert.equal(indexed.status,'completed',indexed.error);report.tasks.push({id:indexed.id,kind:'index'});
  const version=(await pool.query('SELECT * FROM knowledge_versions WHERE id=$1',[saved.versionId])).rows[0];assert.equal(version.status,'ready');
  assert.equal((await pool.query('SELECT active_version FROM knowledge_bases WHERE id=$1',[saved.baseId])).rows[0].active_version,saved.versionId);
  assert.ok((await pool.query('SELECT 1 FROM task_outbox WHERE task_id=$1 AND sent_at IS NOT NULL',[indexed.id])).rowCount);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM model_calls WHERE task_id=$1',[indexed.id])).rows[0].n,0);
  pass('HTTP save → PostgreSQL outbox → RabbitMQ → index worker → keyword index',{taskId:indexed.id});
  const client=await cache();const events=await client.xRange('events:'+indexed.id,'-','+');assert.ok(events.some(e=>JSON.parse(e.message.data).type==='completed'));pass('Redis Streams contains completed index events',{events:events.length});
  const sse=await fetch(base+'/api/research/jobs/'+indexed.id+'/events',{headers:{Cookie:'stock_session='+token},signal:AbortSignal.timeout(10000)});const replay=await sse.text();assert.match(replay,/completed/);pass('SSE replays persisted stream and final result');
  const task=await store.tx(async c=>{const t=await store.task(c,actor,'analysis',{question:'不追高和退出条件',baseId:saved.baseId,versionId:saved.versionId});await c.query('DELETE FROM task_outbox WHERE task_id=$1',[t.id]);return t;});
  // This task is claimed synchronously solely to exercise retrieval against the actual database.
  const claimed=await store.claim(task.id);assert.ok(claimed);
  const evidence=await retrieve(claimed,version,new Models(),new AbortController().signal,pool,{rerank:false});assert.ok(evidence.selected.length);await store.finish(claimed,{references:evidence.selected});report.tasks.push({id:task.id,kind:'retrieval'});
  pass('Actual PostgreSQL Chinese keyword retrieval',{hits:evidence.selected.length});
  await publish(broker.channel,await store.get(indexed.id,actor),randomUUID());await publish(broker.channel,await store.get(indexed.id,actor),randomUUID());await delay(1500);
  assert.equal((await store.get(indexed.id,actor)).attempt_count,1);pass('Duplicate RabbitMQ deliveries do not repeat completed indexing');
  broker.channel.sendToQueue('knowledge.index',Buffer.from('{invalid'),{persistent:true});await broker.channel.waitForConfirms();await delay(1000);
  const dead=await broker.channel.checkQueue('knowledge.index.dead');assert.ok(dead.messageCount>=1);pass('Malformed delivery reaches actual RabbitMQ dead-letter queue',{messages:dead.messageCount});
  const analysis=await call('/api/research/chat',{question:'分析 000001，不追高和退出条件如何判断？',symbol:'000001',conversationId:randomUUID(),asOf,capital:100000,riskPct:0.5,baseId:saved.baseId});
  const answer=await waitTask(analysis.id);report.tasks.push({id:answer.id,kind:'analysis',status:answer.status,error:answer.error});
  assert.equal(answer.status,'completed',answer.error);assert.ok(answer.result.references.length);assert.ok(answer.result.narrative);assert.equal(answer.result.aiMode,'deepseek');
  const analysisEvents=await client.xRange('events:'+answer.id,'-','+');
  const cacheHit=analysisEvents.some(e=>JSON.parse(e.message.data).payload?.message?.includes('当天缓存'));
  pass('Agent worker → Python AKShare data → keyword retrieval → live DeepSeek answer',{taskId:answer.id,source:answer.result.source,asOf:answer.result.asOf,references:answer.result.references.length,cacheHit});
  const backtest=await call('/api/research/backtests',{symbol:'000001',capital:100000,start:startDate.toISOString().slice(0,10),end:asOf,fast:5,slow:20,allocationPct:20,commissionBps:3,stampTaxBps:5,slippageBps:5});
  const calculated=await waitTask(backtest.id);report.tasks.push({id:calculated.id,kind:'backtest',status:calculated.status,error:calculated.error});assert.equal(calculated.status,'completed',calculated.error);assert.ok(calculated.result.metrics.tradingDays>0);pass('Dedicated quant queue and Python backtest worker',{taskId:calculated.id,tradingDays:calculated.result.metrics.tradingDays});
  report.status='passed';
}catch(error){report.status='failed';report.error=error.message;console.error(JSON.stringify({error:error.message}));process.exitCode=1;}
finally{
  report.finishedAt=new Date().toISOString();await fs.writeFile(path.resolve(import.meta.dirname,'../.runtime/verification.json'),JSON.stringify(report,null,2));
  await pool.query('DELETE FROM app_sessions WHERE user_id=$1',[actor]).catch(()=>{});
  await broker?.connection.close().catch(()=>{});if(redis.isOpen)await redis.quit();await pool.end();
}
