import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { z } from 'zod';

const root = path.resolve(import.meta.dirname, '../../..');
const exec = promisify(execFile);
const result = z.looseObject({runs:z.array(z.unknown()),run:z.looseObject({}).nullable(),
  items:z.array(z.unknown()),stats:z.array(z.unknown()),notice:z.string().optional()});
export class WorkerFailure extends Error {}
const barsResult = z.object({bars:z.array(z.object({
  date:z.string(),open:z.number(),close:z.number(),low:z.number(),high:z.number(),
  volume:z.number(),amount:z.number(),
}))});
export type Mode = 'manual' | 'now' | 'close' | 'warm' | 'list' | 'bars';
export type Output = Partial<z.infer<typeof result> & z.infer<typeof barsResult>>;
interface WorkerOptions { env?: NodeJS.ProcessEnv; args?: string[]; timeout?: number; maxBuffer?: number; code?: string }

export async function runDaily(mode: Mode, id: string | undefined, {
  env=process.env, args=['scripts/daily_picks.py'], maxBuffer=8*1024*1024,
  code, timeout=mode==='list' || mode==='bars' ? 15_000 : mode==='warm' ? 3600_000 : 900_000,
}: WorkerOptions={}): Promise<Output> {
  const python = env.PYTHON_BIN || env.BREADTH_PYTHON_BIN || (process.platform==='win32' ? 'python' : 'python3');
  const db = env.DAILY_PICKS_DB || path.join(env.DATA_DIR || path.join(root,'data'),'daily-picks.sqlite');
  const childEnv: NodeJS.ProcessEnv = {...env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',OPENBLAS_NUM_THREADS:'1',
    OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',NUMEXPR_NUM_THREADS:'1'};
  delete childEnv.DAILY_PICKS_WECOM_WEBHOOK;
  try {
    const command = [...args,'--db',db,'--mode',mode];
    if (id) command.push('--id',id);
    if (mode==='bars' && code) command.push('--code',code);
    const {stdout} = await exec(python,command,{
      cwd:root,env:childEnv,windowsHide:true,timeout,maxBuffer,killSignal:'SIGKILL',encoding:'utf8',
    });
    const data: unknown = JSON.parse(stdout);
    if (mode==='bars') return barsResult.parse(data);
    return mode==='warm' ? z.looseObject({}).parse(data) : result.parse(data);
  } catch (err) {
    if (mode==='now' && err instanceof Error && 'stderr' in err && typeof err.stderr==='string') {
      // Keep raw worker diagnostics private. Only map known scheduling failures.
      const reason = err.stderr.trim();
      if (reason.startsWith('每日选股失败：非实时交易时段：')) {
        throw new WorkerFailure('请在北京时间 9:30–11:30 或 13:00 后重试，收盘后使用当日快照');
      }
      if (reason==='每日选股失败：周末无实时行情') throw new WorkerFailure('周末无实时行情');
    }
    if (err instanceof Error && 'code' in err && err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new WorkerFailure('选股输出超限');
    if (err instanceof Error && 'killed' in err && err.killed) throw new WorkerFailure('选股执行超时');
    throw new WorkerFailure('选股执行失败，请检查行情与服务状态');
  }
}

export async function notify(webhook: string, content: string, fetchImpl: typeof fetch) {
  const url = new URL(webhook);
  if (url.origin !== 'https://qyapi.weixin.qq.com' || url.pathname !== '/cgi-bin/webhook/send'
      || !url.searchParams.get('key') || url.username || url.password) throw new Error('通知地址无效');
  const response = await fetchImpl(url,{
    method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(5000),
    body:JSON.stringify({msgtype:'text',text:{content}}),
  });
  if (!response.ok || (await response.json()).errcode !== 0) throw new Error('企业微信通知失败');
}
