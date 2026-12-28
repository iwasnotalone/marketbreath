import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {WorkerService} from './modules/queue/worker.service.ts';

const id = '00000000-0000-0000-0000-000000000001';
const task = {id, kind:'analysis', owner_id:'owner', status:'queued'};
const message = {content:Buffer.from(JSON.stringify({version:1, task_id:id}))};
function fixture(overrides = {}, kind = 'analysis') {
  const events = [];
  const channel = Object.assign(new EventEmitter(), {
    ack: m => events.push(['ack',m]),
    nack: (...args) => events.push(['nack',...args]),
    close: async () => { events.push('close'); channel.emit('close'); },
  });
  const worker = new WorkerService(kind, {
    pool:{query:async () => ({rows:[task]})},
    store:{claim:async () => task, get:async () => task},
    execute:async () => {}, jobView:t => t,
    emit:async (_, event) => events.push(event), log:() => {},
    ...overrides,
  });
  return {worker,channel,events};
}

test('success and duplicate deliveries ack; invalid, missing, wrong queue and dead tasks nack without requeue', async () => {
  for (const [raw,claimed,expected] of [[task,task,'completed'],[task,null,'ack'],[null,null,'nack'],
    [{...task,kind:'index'},null,'nack'], ...['failed','needs_review'].map(status => [{...task,status},null,'nack'])]) {
    const {worker,channel,events} = fixture({pool:{query:async () => ({rows:[raw]})},store:{claim:async () => claimed,get:async () => task}});
    await worker.consume(channel,message);
    assert.deepEqual(events,expected === 'completed' ? ['completed',['ack',message]] :
      expected === 'ack' ? [['ack',message]] : [['nack',message,false,false]]);
  }
  const {worker,channel,events} = fixture();
  const invalid = {content:Buffer.from('{')};
  await worker.consume(channel,invalid);
  assert.deepEqual(events,[['nack',invalid,false,false]]);
});

test('failure settlement follows persisted status; storage exceptions leave delivery unsettled', async () => {
  for (const status of ['queued','cancelled','failed','needs_review',null]) {
    const {worker,channel,events} = fixture({execute:async () => {throw Error('failed');},
      store:{claim:async () => task,fail:async () => {if (!status) throw Error('offline'); return status;}}});
    await worker.consume(channel,message);
    assert.deepEqual(events,!status ? ['close'] : [status === 'queued' ? 'progress' : status,
      ['queued','cancelled'].includes(status) ? ['ack',message] : ['nack',message,false,false]]);
  }
});

test('compact retries after broker failure, drains aborted execution before reconnect and shuts down', async () => {
  let attempts = 0;
  const trace = [];
  const {worker,channel,events} = fixture({
    connectBroker:async () => {
      trace.push('connect');
      if (++attempts === 1) throw Error('offline');
      if (attempts === 3) worker.stop();
      return {channel,connection:Object.assign(new EventEmitter(), {close:async () => trace.push('disconnect')})};
    },
    execute:async (_,signal) => {
      channel.emit('close');
      await Promise.resolve();
      trace.push(signal.aborted ? 'aborted' : 'running');
      signal.throwIfAborted();
    },
    store:{claim:async () => task,fail:async () => 'queued'},
    delay:async ms => {if (ms === 3000) trace.push('retry'); if (attempts > 3) worker.stop();},
    redis:{isOpen:true,quit:async () => trace.push('redis')},
    pool:{query:async () => ({rows:[task]}),end:async () => trace.push('pool')},
    shutdownTelemetry:async () => trace.push('telemetry'),
  },'compact');
  channel.prefetch = n => trace.push(n);
  channel.consume = (queue,handler) => {if (queue === 'agent.analysis') void handler(message);};
  await worker.run();
  assert.deepEqual(events,['progress',['ack',message]]);
  assert.deepEqual(trace,['connect','retry','connect',1,'aborted','disconnect','retry','connect','disconnect','redis','pool','telemetry']);
});
