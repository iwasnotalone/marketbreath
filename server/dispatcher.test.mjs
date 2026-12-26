import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';

const cli=readFileSync(new URL('./platform/dispatcher.mjs',import.meta.url),'utf8');
const task={event_id:'event',id:'task',trace_id:'trace',kind:'analysis',status:'queued'};

test('deployment CLI boots the TS dispatcher with the existing broker and signal handlers',()=>{
  assert.match(cli,/modules\/queue\/dispatcher\.service\.ts/);
  assert.match(cli,/new DispatcherRepository\(transaction\)/);
  assert.match(cli,/new DispatcherService\(/);
  assert.match(cli,/connectBroker,\s*publish\s*\} from '\.\/broker.mjs'/);
  for(const token of ['SIGINT','SIGTERM','.stop()','.run()'])assert.ok(cli.includes(token));
  assert.doesNotMatch(cli,/task_outbox|while\s*\(/);
});

async function dispatch(rows,{billing=true,failPublish=false,disconnect=false}={}){
  assert.match(cli,/dispatcher\.service\.ts/);
  const {DispatcherService}=await import('./modules/queue/dispatcher.service.ts');
  const {DispatcherRepository}=await import('./modules/queue/dispatcher.repository.ts');
  const events=[],queries=[];
  let connection,attempt=0;
  const repository=new DispatcherRepository(async work=>{
    events.push('begin');
    const row=rows[attempt++];
    if(attempt>=rows.length)service.stop(); // signal during the last transaction
    if(attempt>rows.length)throw Error('unexpected poll');
    try{
      const result=await work({async query(sql,args){
        queries.push([sql,args]);
        if(sql.startsWith('SELECT')){
          if(row instanceof Error)throw row;
          return {rows:row?[row]:[]};
        }
        events.push('update');return {rows:[]};
      }});
      events.push('commit');
      if(disconnect && attempt===1)connection.emit('close');
      return result;
    }catch(error){events.push('rollback');throw error;}
  });
  const service=new DispatcherService(repository,{
    async connectBroker(){
      events.push('connect');connection=new EventEmitter();
      connection.close=async()=>{events.push('close');connection.emit('close');};
      return {connection,channel:'channel'};
    },
    async publish(...args){
      await Promise.resolve();events.push(args);
      if(failPublish)throw Error('unroutable');
    },
    async recover(){events.push('recover');},
    recoverBilling:billing?async()=>{events.push('billing');}:undefined,
    async delay(ms){events.push(ms);if(!attempt)service.stop();},
    log(name,fields){events.push([name,fields]);},
    async endPool(){events.push('pool');},
    async shutdownTelemetry(){events.push('telemetry');},
  });
  await service.run();
  return {events,queries};
}

test('locks one due event and awaits confirmed publish before marking sent and closing',async()=>{
  const {events,queries}=await dispatch([task]);
  assert.deepEqual(events,['connect','recover','billing','begin',['channel',task,'event'],'update',
    ['outbox.delivered',{task_id:'task',trace_id:'trace'}],'commit','close','pool','telemetry']);
  assert.match(queries[0][0],/o.sent_at IS NULL AND o.available_at<=now\(\) ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT 1/);
  assert.match(queries[1][0],/sent_at=now\(\),publish_attempts=publish_attempts\+1,last_error=NULL WHERE id=\$1/);
  assert.deepEqual(queries[1][1],['event']);
});

test('publish rejection commits a five-second retry without delivery or reconnect',async()=>{
  const {events,queries}=await dispatch([task],{failPublish:true,billing:false});
  assert.deepEqual(events,['connect','recover','begin',['channel',task,'event'],'update','commit','close','pool','telemetry']);
  assert.match(queries[1][0],/publish_attempts=publish_attempts\+1,last_error=\$2,available_at=now\(\)\+interval '5 seconds' WHERE id=\$1/);
  assert.doesNotMatch(queries[1][0],/sent_at/);
  assert.deepEqual(queries[1][1],['event','unroutable']);
});

test('idle waits one second, reconnects after close and consumes cancelled rows without publish',async()=>{
  const {events,queries}=await dispatch([null,{...task,status:'cancelled'}],{disconnect:true});
  assert.deepEqual(events,['connect','recover','billing','begin','commit',1000,'connect','recover','billing','begin','update',
    ['outbox.delivered',{task_id:'task',trace_id:'trace'}],'commit','close','pool','telemetry']);
  assert.match(queries[2][0],/sent_at=now/);
});

test('transaction failure rolls back, closes broker and backs off before recovering',async()=>{
  const {events}=await dispatch([Object.assign(Error('offline'),{code:'08006'}),null]);
  assert.deepEqual(events,['connect','recover','billing','begin','rollback',['dispatcher.unavailable',{code:'08006'}],
    'close',3000,'connect','recover','billing','begin','commit',1000,'close','pool','telemetry']);
});
