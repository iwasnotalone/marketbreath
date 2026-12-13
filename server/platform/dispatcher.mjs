import 'dotenv/config';
import {billing,billingEnabled} from './billing.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {pool,transaction} from './db.mjs';
import {store} from './store.mjs';
import {connectBroker,publish} from './broker.mjs';
import {log,shutdownTelemetry} from './telemetry.mjs';
let stopped=false,broker;
for(const event of ['SIGTERM','SIGINT'])process.on(event,()=>{stopped=true;});
while(!stopped){
  try {
    if(!broker){broker=await connectBroker();broker.connection.on('close',()=>{broker=null;});}
    await store.recover();if(billingEnabled)await billing.recover();
    const sent=await transaction(async client=>{
      const row=(await client.query('SELECT o.id AS event_id,t.* FROM task_outbox o JOIN agent_tasks t ON t.id=o.task_id WHERE o.sent_at IS NULL AND o.available_at<=now() ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT 1')).rows[0];
      if(!row)return false;
      try {
        if(row.status==='queued')await publish(broker.channel,row,row.event_id);
        await client.query('UPDATE task_outbox SET sent_at=now(),publish_attempts=publish_attempts+1,last_error=NULL WHERE id=$1',[row.event_id]);
        log('outbox.delivered',{task_id:row.id,trace_id:row.trace_id});
      }catch(error){await client.query("UPDATE task_outbox SET publish_attempts=publish_attempts+1,last_error=$2,available_at=now()+interval '5 seconds' WHERE id=$1",[row.event_id,error.message]);}
      return true;
    });
    if(!sent)await delay(1000);
  } catch(error){log('dispatcher.unavailable',{code:error.code||error.name});await broker?.connection.close().catch(()=>{});broker=null;await delay(3000);}
}
await broker?.connection.close();await pool.end();await shutdownTelemetry();
