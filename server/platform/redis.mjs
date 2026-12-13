import {createClient} from 'redis';
export const redis=createClient({url:process.env.REDIS_URL||'redis://127.0.0.1:6379',disableOfflineQueue:true,commandsQueueMaxLength:1000,socket:{connectTimeout:3000,socketTimeout:5000,reconnectStrategy:retries=>Math.min(100*retries,3000)}});
redis.on('error',()=>{});
let connection;
export async function cache() {
  if(!redis.isOpen)connection=redis.connect();
  if(!redis.isReady){let timer;try{await Promise.race([connection,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Redis unavailable')),3500);timer.unref();})]);}finally{clearTimeout(timer);}}
  if(!redis.isReady)throw Error('Redis unavailable');return redis.withAbortSignal(AbortSignal.timeout(4000));
}
export async function rateLimit(key,limit,seconds) {
  const client=await cache();
  const count=await client.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",{keys:['limit:'+key],arguments:[String(seconds)]});
  return Number(count)<=limit;
}
let pauseEventsUntil=0;
export async function emit(task,type,payload) {
  if(Date.now()<pauseEventsUntil)return;
  try { const client=await cache();const key='events:'+task.id;await client.xAdd(key,'*',{data:JSON.stringify({type,payload,task_id:task.id,attempt_id:task.attempt_id})},{TRIM:{strategy:'MAXLEN',strategyModifier:'~',threshold:2000}});await client.expire(key,3600); }
  catch {pauseEventsUntil=Date.now()+10000; /* Final state remains available from PostgreSQL. */ }
}
