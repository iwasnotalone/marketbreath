import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';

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
  const {createCompact} = await import('./platform/compact.mjs');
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

test('PG_POOL_MAX configures the actual pool within 1..10', async () => {
  const original = process.env.PG_POOL_MAX;
  try {
    for (const [value, expected] of [['3',3], ['1',1], ['0',1], ['999',10], ['2x',10], ['1.5',10], ['',10]]) {
      process.env.PG_POOL_MAX = value;
      const {pool} = await import(`./platform/db.mjs?max=${value}`);
      try { assert.equal(pool.options.max, expected); } finally { await pool.end(); }
    }
  } finally {
    if (original === undefined) delete process.env.PG_POOL_MAX;
    else process.env.PG_POOL_MAX = original;
  }
});
