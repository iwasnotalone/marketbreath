import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/reverse_study.py', import.meta.url));
const observation = z.strictObject({symbol:z.string().regex(/^\d{6}$/), date:z.iso.date()});
const requestSchema = z.strictObject({
  cases: z.array(observation).min(1).max(12),
  horizon: z.literal([5, 10, 20]),
  threshold: z.number().min(0).max(50),
});
const sample = observation.extend({
  name:z.string(), source:z.string(), endDate:z.iso.date(), returnPct:z.number(),
  hit:z.boolean(), features:z.array(z.number()),
});
const responseSchema = z.object({
  samples:z.array(sample), controls:z.array(sample), warnings:z.array(z.string()),
  features:z.array(z.object({
    label:z.string(), unit:z.enum(['%', '倍']), mean:z.number(), min:z.number(), max:z.number(),
    hitMean:z.number().nullable(), missMean:z.number().nullable(),
  })).min(1),
});

export async function runStudy(body, {args=[script], timeout=60_000} = {}) {
  const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  const task = execute(python, args, {
    windowsHide:true, timeout, killSignal:'SIGKILL', maxBuffer:1024 * 1024,
    env:{...process.env, PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8'},
  });
  // A worker that exits before reading stdin can close its pipe early.
  task.child.stdin?.on('error', () => task.child.kill('SIGKILL'));
  task.child.stdin?.end(JSON.stringify(body));
  return JSON.parse((await task).stdout);
}

function localLimit() {
  const accounts = new Map();
  return (key, limit, seconds) => {
    const now = Date.now();
    for (const [id, entry] of accounts) if (entry.until <= now) accounts.delete(id);
    const entry = accounts.get(key) ?? {count:0, until:now + seconds * 1000};
    accounts.set(key, entry);
    return ++entry.count <= limit;
  };
}

export function createReverseStudy({run=runStudy, rateLimit=localLimit()} = {}) {
  let active = 0;
  return async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({error:'请提供 1–12 组六位股票代码和有效日期（YYYY-MM-DD），周期为 5、10 或 20，阈值为 0–50。'});
    try {
      if (!await rateLimit('reverse-study:' + req.user.id, 6, 60)) {
        return res.set('Retry-After','60').status(429).json({error:'提交过于频繁，请稍后重试'});
      }
      if (active >= 2) return res.status(503).json({error:'研究服务繁忙，请稍后重试'});
      active++;
      let output;
      try { output = await run(parsed.data); } finally { active--; }
      if (typeof output?.error === 'string' && output.error.trim()) return res.status(422).json({error:output.error});
      const result = responseSchema.parse(output);
      const {cases} = parsed.data;
      if (result.samples.length !== cases.length || result.samples.some((s,i) => s.symbol !== cases[i].symbol || s.date !== cases[i].date)
          || [...result.samples, ...result.controls].some(s => s.features.length !== result.features.length)) {
        throw new Error('研究结果与输入不匹配');
      }
      return res.json(result);
    } catch (error) {
      return res.status(503).json({error:error?.killed ? '研究计算超时，请减少案例后重试' : '研究服务暂不可用，请稍后重试'});
    }
  };
}
