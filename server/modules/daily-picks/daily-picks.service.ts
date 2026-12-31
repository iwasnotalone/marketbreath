import { notify, runDaily, WorkerFailure, type Mode, type Output } from './daily-picks.repository.ts';

type Runner = (mode: Mode, id?: string, code?: string) => Output | Promise<Output>;
export interface DailyPicksOptions {
  env?: NodeJS.ProcessEnv;
  run?: Runner;
  now?: () => number;
  fetchImpl?: typeof fetch;
}
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone:'Asia/Shanghai',weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
const slots = new Map<string, 'close' | 'warm'>([['15:15','close'],['15:30','close'],['19:00','warm']]);

export class DailyPicksService {
  private readonly run: Runner;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly enabled: boolean;
  private reading = false;
  private barReaders = 0;
  private busy = false;
  private notice?: string;
  private next = {manual:0, now:0};
  private lastMinute = -1;
  private completedCloseDay?: string;
  private timer?: NodeJS.Timeout;

  constructor({env=process.env,run,now=Date.now,fetchImpl=fetch}: DailyPicksOptions={}) {
    this.env = env;
    this.enabled = !['0','false','off'].includes(env.DAILY_PICKS_SCHEDULE?.trim().toLowerCase() ?? '');
    this.run = run ?? ((mode,id,code) => runDaily(mode,id,{env,code}));
    this.now = now;
    this.fetchImpl = fetchImpl;
  }

  async list(id?: string) {
    if (this.reading) return {ok:false, body:{error:'正在读取选股记录，请稍后重试'}};
    this.reading = true;
    try {
      const data = await this.run('list',id);
      return {ok:true, body:{...data,busy:this.busy,notice:this.notice || data.notice}};
    } catch {
      return {ok:false, body:{error:'选股记录读取失败',busy:this.busy,notice:this.notice}};
    } finally { this.reading = false; }
  }

  async bars(id: string, code: string) {
    // Each read starts a Python process. Leave capacity for list polling.
    if (this.barReaders >= 4) return {ok:false,body:{error:'K 线读取繁忙，请稍后重试'}};
    this.barReaders++;
    try {
      const {bars} = await this.run('bars',id,code);
      return {ok:true,body:{bars}};
    } catch {
      return {ok:false,body:{error:'选股 K 线读取失败'}};
    } finally { this.barReaders--; }
  }

  request(mode: 'manual' | 'now') {
    if (this.busy) return {status:409,body:{error:'已有选股任务运行中'}};
    const time = this.now();
    if (time < this.next[mode]) {
      const retry = Math.ceil((this.next[mode]-time)/1000);
      return {status:429,retry,body:{error:mode==='manual' ? '扫描过于频繁，请稍后重试' : `实时筛选过于频繁，请 ${retry} 秒后重试`}};
    }
    this.next[mode] = time + (mode==='manual' ? 60_000 : 10_000);
    void this.execute(mode);
    return {status:202,body:{busy:true}};
  }

  private async execute(mode: Exclude<Mode,'list'|'bars'>, scheduledDay?: string) {
    this.busy = true;
    this.notice = undefined;
    let message: string;
    try {
      const data = await this.run(mode);
      if (mode!=='warm' && data.run?.count == null && data.items == null) throw new Error('选股结果缺少统计');
      if (mode==='close') this.completedCloseDay = scheduledDay;
      const count = data.run?.count ?? data.items?.length;
      message = mode==='now' ? `实时筛选 ${data.run?.date || ''} 完成，入选 ${count} 条`
        : mode==='warm' ? '每日选股行情预热完成'
        : `每日选股 ${mode} ${data.run?.date || ''} 完成，入选 ${count} 条`;
      if (mode==='now') this.notice = message;
    } catch (err) {
      this.notice = mode==='now'
        ? `实时筛选失败：${err instanceof WorkerFailure ? err.message : '请检查行情与服务状态'}`
        : `${mode} ${err instanceof WorkerFailure ? err.message : '每日选股执行失败'}`;
      message = this.notice;
    }
    try {
      const webhook = this.env.DAILY_PICKS_WECOM_WEBHOOK;
      if (webhook) await notify(webhook,message,this.fetchImpl);
    } catch {
      this.notice = `${this.notice || message}；企业微信通知失败`;
    } finally { this.busy = false; }
  }

  tick(time=this.now()) {
    if (!this.enabled) return;
    const {weekday,year,month,day,hour,minute} = Object.fromEntries(clock.formatToParts(time).map(p => [p.type,p.value]));
    const scheduledDay = `${year}-${month}-${day}`;
    const mode = slots.get(`${hour}:${minute}`);
    const slot = Math.floor(time/60_000);
    if (!mode || weekday==='Sat' || weekday==='Sun' || slot <= this.lastMinute) return;
    if (mode==='close' && this.completedCloseDay===scheduledDay) return;
    if (this.busy) {
      this.notice = `${mode} 定时选股已跳过：已有任务运行中`;
      return;
    }
    this.lastMinute = slot;
    return this.execute(mode,scheduledDay);
  }

  start() {
    if (!this.enabled || this.timer) return this.timer;
    void this.tick();
    this.timer = setInterval(() => this.tick(),15_000).unref();
    return this.timer;
  }

  onModuleDestroy() { clearInterval(this.timer); }
}
