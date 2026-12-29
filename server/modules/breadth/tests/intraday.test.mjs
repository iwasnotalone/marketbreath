import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { normalizeIntraday, createIntradayHandler } from '../intraday.ts';

async function endpoint(t, options) {
  const server = express().get('/api/breadth/intraday', createIntradayHandler(options)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return () => fetch(`http://127.0.0.1:${server.address().port}/api/breadth/intraday`);
}

test('concurrent requests share a fetch; cache rechecks lunch and refreshes after TTL', async t => {
  let now = at('11:29:59');
  let calls = 0;
  const get = await endpoint(t, { now: () => now, fetchImpl: async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 30));
    return Response.json(frame());
  } });
  const responses = await Promise.all([get(), get()]);
  for (const res of responses) {
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal((await res.json()).status, 'live');
  }
  now = at('11:30:00');
  assert.equal((await (await get()).json()).status, 'break');
  assert.equal(calls, 1);
  now = at('11:31:00');
  await get();
  assert.equal(calls, 2);
});

test('a cached live frame expires at validUntil, even before the 15-second refresh', async t => {
  let now = at('14:59:55');
  const get = await endpoint(t, { now: () => now, fetchImpl: () => Response.json(frame('14:59:50', '14:59:56')) });
  assert.equal((await (await get()).json()).status, 'live');
  now = at('14:59:56');
  assert.equal((await (await get()).json()).status, 'stale');
  now = at('15:00:00');
  assert.equal((await (await get()).json()).status, 'closed');
});

test('timeout, HTTP and malformed responses return 503 without poisoning retries', async t => {
  const attempts = [
    signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    () => new Response('private', { status: 500 }), () => new Response('{'),
    () => Response.json({ ...frame(), rows: [] }), () => Response.json(frame()),
  ];
  const get = await endpoint(t, { proxy: '', timeoutMs: 20, now: () => at('11:29:59'),
    fetchImpl: (_, { signal }) => attempts.shift()(signal) });
  for (let i = 0; i < 4; i++) {
    const res = await get();
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: '盘中快照暂不可用' });
  }
  assert.equal((await get()).status, 200);
});

const proxy = 'http://127.0.0.1:7890';
const offline = async () => { throw new TypeError('fetch failed'); };

test('only an opted-in network rejection retries once and normalizes the proxy frame', async t => {
  const calls = [];
  const options = { now: () => at('11:29:59'), fetchImpl: offline,
    fallback: async (address, signal) => { calls.push([address, signal]); return frame(); } };
  const disabled = await endpoint(t, { ...options, proxy: '' });
  assert.equal((await disabled()).status, 503);
  assert.equal(calls.length, 0);
  const enabled = await endpoint(t, { ...options, proxy });
  assert.deepEqual(await (await enabled()).json(), normalizeIntraday(frame(), options.now()));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], proxy);
  assert.ok(calls[0][1] instanceof AbortSignal);
});

test('direct success, redirects, HTTP errors, bad JSON and invalid frames never use proxy', async t => {
  const responses = [Response.redirect('https://example.org'), new Response('', { status: 500 }),
    new Response('{'), Response.json({ rows: [] }), Response.json(frame())];
  let retries = 0;
  const get = await endpoint(t, { proxy, now: () => at('11:29:59'), fetchImpl: () => responses.shift(),
    fallback: async () => { retries++; return frame(); } });
  for (const status of [503, 503, 503, 503, 200]) assert.equal((await get()).status, status);
  assert.equal(retries, 0);
});

test('invalid proxy data returns 503 and is not cached', async t => {
  let retries = 0;
  const get = await endpoint(t, { proxy, now: () => at('11:29:59'), fetchImpl: offline,
    fallback: async () => ++retries === 1 ? { ...frame(), rows: [] } : frame() });
  assert.equal((await get()).status, 503);
  assert.equal((await get()).status, 200);
});

const iso = time => `2026-12-14T${time}+08:00`;
const at = time => Date.parse(iso(time));
const frame = (time = '11:29:22', end = '11:32:22') => ({
  trade_date: '20261214', as_of: iso(time), valid_until: iso(end), status: 'live',
  columns: ['time', 'flat', 'up', 'down', 'limit_up', 'sample'],
  rows: [[time, 151, 3694, 1540, 45, 5385]],
});

test('map named columns and keep the latest observation per minute in chronological order', () => {
  const data = frame();
  data.rows.push(['11:28:50', 1, 2, 3, 0, 6], ['11:29:01', 1, 2, 3, 0, 6]);
  assert.deepEqual(normalizeIntraday(data, at('11:29:40')), {
    date: '2026-12-14', asOf: data.as_of, validUntil: data.valid_until, status: 'live',
    records: [
      { time: '11:28:50', flat: 1, up: 2, down: 3, sample: 6 },
      { time: '11:29:22', flat: 151, up: 3694, down: 1540, sample: 5385 },
    ],
  });
});

test('reject invalid dates, sessions, timestamps, counts and schema without dropping bad rows', () => {
  for (const change of [
    { trade_date: '20261213' }, { trade_date: '2026-12-14' }, { status: 'unknown' },
    { as_of: '2026-12-14T11:29:22' }, { valid_until: iso('11:29:21') },
    { valid_until: '2026-02-30T11:32:22+08:00' }, { rows: [] }, { columns: ['time'] },
    ...['09:29:59', '11:31:00', '12:59:59', '15:01:00', '10:60:00', '10:20:60'].map(t => ({ rows: [[t, 1, 2, 3, 0, 6]] })),
    ...[[1,2,3,7], [0,0,0,0], [-1,2,3,4], [1.5,1.5,3,6], [1,'2',3,6]].map(([f,u,d,s]) =>
      ({ rows: [...frame().rows, ['11:29:01', f, u, d, 0, s]] })),
  ]) assert.throws(() => normalizeIntraday({ ...frame(), ...change }, at('15:01:00')), JSON.stringify(change));
  assert.throws(() => normalizeIntraday(frame(), at('11:28:00')));
});

test('Beijing session boundaries override live; expired and prior-day data cannot be live', () => {
  const pm = frame('14:59:50', '15:02:50');
  assert.equal(normalizeIntraday(frame(), at('11:30:00')).status, 'break');
  assert.equal(normalizeIntraday(frame(), at('13:00:00')).status, 'stale');
  assert.equal(normalizeIntraday(pm, at('15:00:00')).status, 'closed');
  assert.equal(normalizeIntraday(pm, Date.parse('2026-12-15T10:00:00+08:00')).status, 'stale');
  assert.equal(normalizeIntraday(frame('13:00:00', '13:03:00'), at('13:03:00')).status, 'stale');
  assert.equal(normalizeIntraday({ ...pm, status: 'stale' }, at('14:59:59')).status, 'stale');
  assert.equal(normalizeIntraday({ ...pm, as_of: '2026-12-14T06:59:50Z' }, at('14:59:59')).status, 'live');
});

test('accept the upstream lunch_break frame and last observation seconds after 11:30', () => {
  const lunch = { ...frame('11:30:20', '13:03:00'), status: 'lunch_break' };
  assert.equal(normalizeIntraday(lunch, at('11:50:00')).status, 'break');
  assert.equal(normalizeIntraday(lunch, at('13:00:00')).status, 'stale');
  const missingMorning = { ...frame('09:31:36', '13:03:00'), status: 'lunch_break' };
  assert.equal(normalizeIntraday(missingMorning, at('11:50:00')).status, 'stale');
});

test('final auction observation seconds after 15:00 remains closed, never live', () => {
  const close = { ...frame('15:00:20', '15:03:00'), status: 'closed' };
  assert.equal(normalizeIntraday(close, at('15:00:30')).status, 'closed');
  assert.equal(normalizeIntraday(close, at('16:00:00')).status, 'closed');
  const missingAfternoon = { ...frame('11:30:20', '13:03:00'), status: 'closed' };
  assert.equal(normalizeIntraday(missingAfternoon, at('16:00:00')).status, 'stale');
});
