// 恢恢量化：剔除 ST、只计有成交的股票。独立快照，不补帧、不拼接历史广度。
import https from 'node:https';

const source = 'https://query.yzzt.top:2087/rt/public/market_trend.json';
type Minute = {time:string; up:number; down:number; flat:number; sample:number};
type Frame = {trade_date:string; as_of:string; valid_until:string; status:string; columns:string[]; rows:unknown[]};
type Snapshot = {date:string; asOf:string; validUntil:string; status:string; records:Minute[]};
export type IntradayResponse = { set:(name:string,value:string)=>unknown; status:(code:number)=>IntradayResponse; json:(body:unknown)=>unknown };
const beijing = (ms:number) => new Date(ms + 8 * 3600_000).toISOString();

function check(condition:unknown): asserts condition {
  if (!condition) throw new Error('盘中快照数据无效');
}

function timestamp(value:unknown) {
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value));
  const ms = Date.parse(value);
  const day = value.slice(0, 10);
  check(Number.isFinite(ms) && new Date(day).toISOString().startsWith(day));
  return ms;
}

function sessionStatus({ date, status, validUntil, records }:Snapshot, now:number) {
  const local = beijing(now);
  const time = local.slice(11, 19);
  if (!local.startsWith(date) || status === 'stale') return 'stale';
  if (time < '09:30:00') return 'closed';
  const latest = Date.parse(`${date}T${records.at(-1)!.time}+08:00`);
  // A complete closing chart needs an observation near the session end.
  if (time >= '15:00:00') return latest < Date.parse(`${date}T14:57:00+08:00`) ? 'stale' : 'closed';
  if (time >= '11:30:00' && time < '13:00:00') return latest < Date.parse(`${date}T11:27:00+08:00`) ? 'stale' : 'break';
  // A renewed envelope alone does not make an old observation live.
  if (now >= Date.parse(validUntil) || now - latest >= 180_000) return 'stale';
  return status;
}

export function normalizeIntraday({ trade_date, as_of, valid_until, status, columns, rows }:Frame, now = Date.now()):Snapshot {
  const observed = timestamp(as_of);
  const local = beijing(observed);
  const date = local.slice(0, 10);
  check(trade_date === date.replaceAll('-', '') && observed <= now && timestamp(valid_until) > observed);
  check(![0, 6].includes(new Date(date).getUTCDay()));
  check(['live', 'break', 'lunch_break', 'closed', 'stale'].includes(status));
  check(Array.isArray(columns) && new Set(columns).size === columns.length && Array.isArray(rows) && rows.length);
  const indices = ['time', 'up', 'down', 'flat', 'sample'].map(key => columns.indexOf(key));
  check(!indices.includes(-1));
  const minutes = new Map<string,Minute>();
  for (const row of rows) {
    check(Array.isArray(row) && row.length === columns.length);
    const [time, up, down, flat, sample] = indices.map(i => row[i]);
    check(typeof time === 'string' && /^\d{2}:[0-5]\d:[0-5]\d$/.test(time) && time <= local.slice(11, 19));
    // Closing observations may be stamped seconds after 11:30 or 15:00.
    check((time >= '09:30:00' && time < '11:31:00') || (time >= '13:00:00' && time < '15:01:00'));
    check([up, down, flat, sample].every(n => Number.isSafeInteger(n) && n >= 0));
    check(sample > 0 && up + down + flat === sample);
    const minute = time.slice(0, 5);
    if (time >= (minutes.get(minute)?.time ?? '')) {
      minutes.set(minute, { time, up, down, flat, sample });
    }
  }
  const records = [...minutes.values()].sort((a, b) => a.time.localeCompare(b.time));
  const snapshot = { date, asOf: as_of, validUntil: valid_until, status: status === 'lunch_break' ? 'break' : status, records };
  return { ...snapshot, status: sessionStatus(snapshot, now) };
}

async function readFrame(body:AsyncIterable<Uint8Array>|null):Promise<Frame> {
  check(body);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > 1024 * 1024) throw new Error('盘中快照过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function proxyFrame(proxy:string, signal:AbortSignal) {
  const agent = new https.Agent({ proxyEnv: { HTTPS_PROXY: proxy } });
  try {
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      https.get(source, { agent, signal, rejectUnauthorized: true }, resolve).on('error', reject);
    });
    if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
      response.destroy();
      throw new Error('盘中快照请求失败');
    }
    return await readFrame(response);
  } finally {
    agent.destroy();
  }
}

export function createIntradayHandler({
  fetchImpl = fetch, now = Date.now, timeoutMs = 5000,
  proxy = process.env.INTRADAY_PROXY, fallback = proxyFrame,
} = {}) {
  let cached:Snapshot|undefined, pending:Promise<Snapshot>|undefined;
  let refreshAt = 0;

  async function loadFrame() {
    let response;
    // Manual redirects keep 3xx responses out of the network rejection path.
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      response = await fetchImpl(source, { signal, redirect: 'manual' });
    } catch (error) {
      if (!proxy?.trim()) throw error;
      return fallback(proxy, AbortSignal.timeout(timeoutMs));
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('盘中快照请求失败');
    }
    return readFrame(response.body);
  }

  async function refresh() {
    cached = normalizeIntraday(await loadFrame(), now());
    refreshAt = now() + 15_000;
    return cached;
  }

  return async (_req:unknown, res:IntradayResponse) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (!cached || now() >= refreshAt) {
        pending ??= refresh().finally(() => { pending = undefined; });
        cached = await pending;
      }
      res.json({ ...cached, status: sessionStatus(cached, now()) });
    } catch {
      res.status(503).json({ error: '盘中快照暂不可用' });
    }
  };
}
