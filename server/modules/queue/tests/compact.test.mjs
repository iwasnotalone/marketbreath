import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';

test('platform entries delegate to queue TS services', async () => {
  for (const name of ['compact', 'worker']) {
    const source = await readFile(new URL(`../../../platform/${name}.mjs`, import.meta.url), 'utf8');
    assert.ok(source.includes(`../modules/queue/${name}.service.ts`), `${name} service not wired`);
    assert.doesNotMatch(source, /\.consume\(|\.prefetch\(|\.nack\(/);
  }
  const entry = await import('../../../platform/compact.mjs');
  const service = await import('../compact.service.ts');
  assert.equal(entry.createCompact, service.createCompact);
});

function channel() {
  const handlers = new Map();
  return {
    handlers,
    prefetch(n) { assert.equal(n, 1); },
    consume(queue, handler, options) {
      assert.equal(options.noAck, false);
      handlers.set(queue, handler);
    },
  };
}

test('compact serializes all queues across reconnect and drops stale deliveries', async () => {
  const {createCompact} = await import('../../../platform/compact.mjs');
  const old = channel(), next = channel(), events = [];
  const hold = Promise.withResolvers();
  const worker = createCompact(async (ch, message, kind, signal) => {
    events.push(kind);
    if (ch === old) {
      signal.addEventListener('abort', () => events.push('abort'));
      await hold.promise;
    }
    events.push(message);
  });
  const session = new AbortController();
  await worker.subscribe(old, session.signal);
  const first = old.handlers.get('knowledge.index')('done');
  const stale = old.handlers.get('agent.analysis')('stale');
  await tick();
  session.abort();
  await worker.subscribe(next, new AbortController().signal);
  const second = next.handlers.get('agent.analysis')('ok');
  const third = next.handlers.get('quant.backtest')('end');
  await tick();
  assert.deepEqual(events, ['index', 'abort']);
  hold.resolve();
  await Promise.all([first, stale, second, third]);
  assert.deepEqual(events, ['index', 'abort', 'done', 'analysis', 'ok', 'backtest', 'end']);
});

test('unexpected failure closes the old channel without poisoning the next session', async () => {
  const {createCompact} = await import('../../../platform/compact.mjs');
  const old = channel(), next = channel(), events = [];
  const session = new AbortController();
  old.close = async () => { events.push('close'); session.abort(); throw Error('closed'); };
  const worker = createCompact(async (_, message) => {
    events.push(message);
    if (message === 'bad') throw Error('unexpected');
  });
  await worker.subscribe(old, session.signal);
  old.handlers.get('agent.analysis')('bad');
  old.handlers.get('quant.backtest')('stale');
  await worker.drain();
  await worker.subscribe(next, new AbortController().signal);
  next.handlers.get('knowledge.index')(null);
  next.handlers.get('knowledge.index')('ok');
  await worker.drain();
  assert.deepEqual(events, ['bad', 'close', 'ok']);
});

test('PG_POOL_MAX configures the actual pool within 1..10', async () => {
  const original = process.env.PG_POOL_MAX;
  try {
    for (const [value, expected] of [['3',3], ['1',1], ['0',1], ['999',10], ['2x',10], ['1.5',10], ['',10]]) {
      process.env.PG_POOL_MAX = value;
      const {pool} = await import(`../../../platform/db.mjs?max=${value}`);
      try { assert.equal(pool.options.max, expected); } finally { await pool.end(); }
    }
  } finally {
    if (original === undefined) delete process.env.PG_POOL_MAX;
    else process.env.PG_POOL_MAX = original;
  }
});
