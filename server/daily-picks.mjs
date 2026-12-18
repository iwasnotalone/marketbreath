import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';

const root = fileURLToPath(new URL('../',import.meta.url));
const exec = promisify(execFile);
const result = z.looseObject({runs:z.array(z.unknown()),run:z.looseObject({}).nullable(),
  items:z.array(z.unknown()),stats:z.array(z.unknown()),notice:z.string().optional()});
class WorkerFailure extends Error {}

export async function runDaily(mode,id,{
  env=process.env, args=['scripts/daily_picks.py'], maxBuffer=8*1024*1024,
  timeout=mode==='list' ? 15_000 : mode==='warm' ? 3600_000 : 900_000,
}={}) {
  const python = env.PYTHON_BIN || (process.platform==='win32' ? 'python' : 'python3');
  const db = env.DAILY_PICKS_DB || path.join(env.DATA_DIR || path.join(root,'data'),'daily-picks.sqlite');
  const childEnv = {...env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',OPENBLAS_NUM_THREADS:'1',
    OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',NUMEXPR_NUM_THREADS:'1'};
  delete childEnv.DAILY_PICKS_WECOM_WEBHOOK;
  try {
    const {stdout} = await exec(python,[...args,'--db',db,'--mode',mode,...(id ? ['--id',id] : [])],{
      cwd:root,env:childEnv,windowsHide:true,timeout,maxBuffer,killSignal:'SIGKILL',encoding:'utf8',
    });
    const data = JSON.parse(stdout);
    return mode==='warm' ? z.looseObject({}).parse(data) : result.parse(data);
  } catch (err) {
    if (err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new WorkerFailure('选股输出超限');
    if (err.killed) throw new WorkerFailure('选股执行超时');
    throw new WorkerFailure('选股执行失败，请检查行情与服务状态');
  }
}

const query = z.strictObject({id:z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/).optional()});

async function notify(webhook,content,fetchImpl) {
  const url = new URL(webhook);
  if (url.origin !== 'https://qyapi.weixin.qq.com' || url.pathname !== '/cgi-bin/webhook/send'
      || !url.searchParams.get('key') || url.username || url.password) throw new Error('通知地址无效');
  const response = await fetchImpl(url,{
    method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(5000),
    body:JSON.stringify({msgtype:'text',text:{content}}),
  });
  if (!response.ok || (await response.json()).errcode !== 0) throw new Error('企业微信通知失败');
}

export function createDailyPicks({requireAuth, requireAdmin, protectWrite}, {
  env=process.env, run=(mode,id)=>runDaily(mode,id,{env}), now=Date.now, fetchImpl=fetch,
}={}) {
  const router = Router();
  let reading = false;
  let busy = false;
  let notice;
  router.get('/', requireAuth, async (req,res) => {
    const input = query.safeParse(req.query);
    if (!input.success) return res.status(400).json({error:'选股批次参数无效'});
    if (reading) return res.status(503).json({error:'正在读取选股记录，请稍后重试'});
    reading = true;
    try {
      const data = await run('list',input.data.id);
      res.set('Cache-Control','no-store').json({...data,busy,notice:notice || data.notice});
    } catch {
      res.status(503).json({error:'选股记录读取失败',busy,notice});
    } finally { reading = false; }
  });
  async function execute(mode) {
    busy = true;
    notice = undefined;
    let message;
    try {
      const data = await run(mode);
      const count = data.run?.count ?? data.items.length;
      message = mode==='now' ? `实时筛选 ${data.run?.date || ''} 完成，入选 ${count} 条`
        : mode==='warm' ? '每日选股行情预热完成'
        : `每日选股 ${mode} ${data.run?.date || ''} 完成，入选 ${count} 条`;
      if (mode==='now') notice = message;
    } catch (err) {
      notice = mode==='now'
        ? `实时筛选失败：${err instanceof WorkerFailure ? err.message : '请检查行情与服务状态'}`
        : `${mode} ${err instanceof WorkerFailure ? err.message : '每日选股执行失败'}`;
      message = notice;
    }
    try {
      if (env.DAILY_PICKS_WECOM_WEBHOOK) await notify(env.DAILY_PICKS_WECOM_WEBHOOK,message,fetchImpl);
    } catch {
      notice = `${notice || message}；企业微信通知失败`;
    } finally { busy = false; }
  }

  let nextManual = 0;
  router.post('/scan', protectWrite, requireAuth, requireAdmin, (req,res) => {
    if (!z.strictObject({}).safeParse(req.body).success || Object.keys(req.query).length) {
      return res.status(400).json({error:'手动扫描仅接受空 JSON 对象'});
    }
    if (busy) return res.status(409).json({error:'已有选股任务运行中'});
    const time = now();
    if (time < nextManual) return res.set('Retry-After',String(Math.ceil((nextManual-time)/1000)))
      .status(429).json({error:'扫描过于频繁，请稍后重试'});
    nextManual = time + 60_000;
    void execute('manual');
    res.status(202).json({busy:true});
  });
  let nextNow = 0;
  router.post('/now', protectWrite, requireAuth, (req,res) => {
    if (!z.strictObject({}).safeParse(req.body).success || Object.keys(req.query).length) {
      return res.status(400).json({error:'实时筛选仅接受空 JSON 对象'});
    }
    if (busy) return res.status(409).json({error:'已有选股任务运行中'});
    const time = now();
    if (time < nextNow) {
      const retry = Math.ceil((nextNow-time)/1000);
      return res.set('Retry-After',String(retry))
        .status(429).json({error:`实时筛选过于频繁，请 ${retry} 秒后重试`});
    }
    nextNow = time + 10_000;
    void execute('now');
    res.status(202).json({busy:true});
  });
  const enabled = env.DAILY_PICKS_SCHEDULE === '1';
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone:'Asia/Shanghai',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  });
  const slots = new Map([['14:30','1430'],['15:10','close'],['19:00','warm']]);
  let lastMinute = -1;
  function tick(time=now()) {
    if (!enabled) return;
    const {weekday,hour,minute} = Object.fromEntries(clock.formatToParts(time).map(p => [p.type,p.value]));
    const mode = slots.get(`${hour}:${minute}`);
    const slot = Math.floor(time/60_000);
    if (!mode || weekday==='Sat' || weekday==='Sun' || slot <= lastMinute) return;
    lastMinute = slot;
    if (busy) {
      notice = `${mode} 定时选股已跳过：已有任务运行中`;
      return;
    }
    return execute(mode);
  }
  function start() {
    if (!enabled) return;
    tick();
    return setInterval(tick,15_000).unref();
  }
  return {router,start,tick};
}
