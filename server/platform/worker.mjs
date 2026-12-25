import 'dotenv/config';
import {setTimeout as delay} from 'node:timers/promises';
import {pool} from './db.mjs';
import {store,jobView} from './store.mjs';
import {queues,terminal} from './config.mjs';
import {connectBroker} from './broker.mjs';
import {execute} from './pipeline.mjs';
import {emit,redis} from './redis.mjs';
import {log,shutdownTelemetry} from './telemetry.mjs';
import {billingEnabled} from './billing.mjs';
import {createCompact} from './compact.mjs';
const kind=process.argv[2];
const compact=kind==='compact'?createCompact(consume):null;
if(!compact&&!Object.hasOwn(queues,kind))throw Error('Usage: node server/platform/worker.mjs index|analysis|backtest|compact');
let stopped=false,broker,session;const active=new Set();
for(const event of ['SIGTERM','SIGINT'])process.on(event,()=>{stopped=true;session?.abort(Error('Worker 正在关闭'));for(const c of active)c.abort(Error('Worker 正在关闭'));});
async function consume(channel,message,expectedKind=kind,sessionSignal) {
  if(!message)return;
  let task,heartbeat,controller;
  try {
    let body;try{body=JSON.parse(message.content.toString());if(body.version!==1||!/^[0-9a-f-]{36}$/i.test(body.task_id))throw Error();}catch{channel.nack(message,false,false);return;}
    const raw=(await pool.query('SELECT * FROM agent_tasks WHERE id=$1',[body.task_id])).rows[0];
    if(!raw){channel.nack(message,false,false);return;}
    if(raw.kind!==expectedKind){channel.nack(message,false,false);return;}
    if(sessionSignal?.aborted)return;
    task=await store.claim(raw.id);
    if(!task){if(['failed','needs_review'].includes(raw.status))channel.nack(message,false,false);else channel.ack(message);return;}
    controller=new AbortController();active.add(controller);
    let checking=false;
    heartbeat=setInterval(async()=>{if(checking)return;checking=true;try{const status=await store.heartbeat(task);if(status!=='running')controller.abort(Error('任务已取消或执行租约失效'));}catch{controller.abort(Error('无法续约，停止执行'));}finally{checking=false;}},10000);
    let timeoutMs=Number(process.env.TASK_TIMEOUT_MS||600000);
    if(billingEnabled&&task.kind==='analysis'){
      const budget=(await pool.query('SELECT policy,created_at FROM ai_budgets WHERE task_id=$1',[task.id])).rows[0];
      if(budget)timeoutMs=Math.max(1,Math.min(timeoutMs,budget.policy.timeoutSeconds*1000-(Date.now()-new Date(budget.created_at).getTime())));
    }
    const timeout=setTimeout(()=>controller.abort(Error('任务超过执行时限')),timeoutMs);
    const signal=sessionSignal?AbortSignal.any([controller.signal,sessionSignal]):controller.signal;
    try{signal.throwIfAborted();await execute(task,signal);}finally{clearTimeout(timeout);}
    await emit(task,'completed',{job:jobView(await store.get(task.id,task.owner_id))});channel.ack(message);
  } catch(error){
    if(task){
      try{const status=await store.fail(task,error);await emit(task,terminal(status)?status:'progress',{message:status==='queued'?'任务将重试':status==='needs_review'?'模型调用结果未确认，请检查执行记录':error.message});if(['failed','needs_review'].includes(status))channel.nack(message,false,false);else channel.ack(message);}
      catch{try{await channel.close();}catch{}} // Connection loss requeues the unacknowledged delivery.
      log('task.error',{task_id:task.id,trace_id:task.trace_id,attempt_id:task.attempt_id,code:error.code||error.name});
    }else{try{await channel.close();}catch{}}
  } finally {clearInterval(heartbeat);if(controller)active.delete(controller);}
}
while(!stopped){
  try {
    broker=await connectBroker();const {channel,connection}=broker;
    if(!compact)await channel.prefetch(Math.max(1,Math.min(8,Number(process.env.WORKER_CONCURRENCY||1))));
    if(stopped){await connection.close();break;}
    const current=compact?new AbortController():null;
    session=current;
    const closed=new Promise(resolve=>{
      const disconnect=()=>{current?.abort(Error('RabbitMQ 连接中断'));resolve();};
      connection.once('close',disconnect);channel.once('close',disconnect);
    });
    if(compact)await compact.subscribe(channel,current.signal);
    else await channel.consume(queues[kind],message=>void consume(channel,message),{noAck:false});
    log('worker.ready',{kind});
    while(!stopped){const disconnected=await Promise.race([closed.then(()=>true),delay(1000).then(()=>false)]);if(disconnected)break;}
  }catch(error){log('worker.unavailable',{kind,code:error.code||error.name});}
  session?.abort(Error('RabbitMQ 连接中断'));
  for(const c of active)c.abort(Error('RabbitMQ 连接中断'));
  if(compact)await compact.drain();
  while(active.size)await delay(100);
  await broker?.connection.close().catch(()=>{});broker=null;if(!stopped)await delay(3000);
}
if(redis.isOpen)await redis.quit();await pool.end();await shutdownTelemetry();