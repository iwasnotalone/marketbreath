import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {assert} from '../../platform/config.mjs';
import {modelConfig,answerWithModel} from '../research/chat-models.ts';
import {charge,estimate,settingsSchema,DEFAULT_DAILY_CREDITS} from './policy.ts';
import type {Provider,Settings,Snapshot} from './policy.ts';

export {DEFAULT_DAILY_CREDITS};

const SEED: Settings = {
  mode:'requests',globalDailyTasks:500,dailyCredits:DEFAULT_DAILY_CREDITS,taskCredits:20,
  globalDailyCny:100,creditsPerCny:100,maxCalls:7,maxOutputTokens:2000,maxLabScriptTokens:8000,
  maxInputBytes:64000,timeoutSeconds:180,backtestsPerDay:20,rates:{},
};
settingsSchema.parse(SEED);

const shanghaiDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());

type Account = {daily_credits:number|null;bonus_credits:number;disabled:boolean;exempt:boolean};
type BudgetRow = {id:string;owner_id:string;kind:string;provider:Provider;model:string;day:string;status:string;daily_reserved:number;bonus_reserved:number;credits:number;policy:string;created_at:number};
type ChargeRow = {status:string;cost_micros:number|null};

function write(db:DatabaseSync,fn:()=>void):void {
  db.exec('BEGIN IMMEDIATE');
  try{fn();db.exec('COMMIT');}
  catch(error){db.exec('ROLLBACK');throw error;}
}

export class SqliteBilling {
  db:DatabaseSync;
  constructor(db:DatabaseSync){
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS ai_settings (id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_accounts (owner_id TEXT PRIMARY KEY, daily_credits INTEGER NULL, bonus_credits INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS ai_budgets (id TEXT PRIMARY KEY, owner_id TEXT, kind TEXT, provider TEXT, model TEXT, day TEXT, status TEXT, daily_reserved INTEGER, bonus_reserved INTEGER, credits INTEGER NOT NULL DEFAULT 0, policy TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ai_charges (id TEXT PRIMARY KEY, budget_id TEXT, kind TEXT, status TEXT, estimated_micros INTEGER, cost_micros INTEGER, input_tokens INTEGER, output_tokens INTEGER, cached_tokens INTEGER, created_at INTEGER, finished_at INTEGER);`);
    db.prepare('INSERT OR IGNORE INTO ai_settings(id,config) VALUES(1,?)').run(JSON.stringify(SEED));
  }
  async settings():Promise<Settings>{return this.readSettings();}
  private readSettings():Settings{
    const row=this.db.prepare('SELECT config FROM ai_settings WHERE id=1').get() as {config:string}|undefined;
    return row?JSON.parse(row.config):{...SEED};
  }
  async account(owner:string):Promise<Account>{return this.readAccount(owner);}
  private readAccount(owner:string):Account{
    this.db.prepare('INSERT INTO ai_accounts(owner_id) VALUES(?) ON CONFLICT(owner_id) DO NOTHING').run(owner);
    const row=this.db.prepare('SELECT daily_credits,bonus_credits,disabled FROM ai_accounts WHERE owner_id=?').get(owner) as {daily_credits:number|null;bonus_credits:number;disabled:number}|undefined;
    const role=(this.db.prepare('SELECT role FROM users WHERE id=?').get(owner) as {role:string}|undefined)?.role??'user';
    const disabled=Boolean(row?.disabled);
    return {daily_credits:row?.daily_credits??null,bonus_credits:row?.bonus_credits??0,disabled,exempt:role==='admin'&&!disabled};
  }
  dailyUsed(owner:string):number{
    const row=this.db.prepare("SELECT coalesce(sum(CASE WHEN status='settled' THEN min(credits,daily_reserved) ELSE daily_reserved END),0) AS used FROM ai_budgets WHERE owner_id=? AND day=?").get(owner,shanghaiDate()) as {used:number};
    return row.used;
  }
  async available(owner:string,config:Settings,account:Account){return this.readAvailable(owner,config,account);}
  private readAvailable(owner:string,config:Settings,account:Account){
    const used=this.dailyUsed(owner);
    const daily=Math.max(0,(account.daily_credits??config.dailyCredits)-used);
    return {daily,bonus:account.bonus_credits,remaining:daily+account.bonus_credits};
  }
  active(owner:string):boolean{
    return this.db.prepare("SELECT 1 FROM ai_budgets WHERE owner_id=? AND status='reserved' LIMIT 1").get(owner)!==undefined;
  }
  recent(owner:string):boolean{
    return this.db.prepare('SELECT 1 FROM ai_budgets WHERE owner_id=? AND created_at>? LIMIT 1').get(owner,Date.now()-3000)!==undefined;
  }
  dailyTasks():number{
    return (this.db.prepare('SELECT count(*) AS n FROM ai_budgets WHERE day=?').get(shanghaiDate()) as {n:number}).n;
  }
  async reserve(owner:string,kind:string,provider:Provider='deepseek',taskId:string|null=null):Promise<string>{
    this.recover(owner);
    const id=randomUUID();
    write(this.db,()=>{
      const config=this.readSettings(),account=this.readAccount(owner),model=modelConfig(provider).model;
      assert(!account.disabled,'此账号的 AI 调用已暂停，请联系管理员',403);
      assert(!this.active(owner),'已有 AI 任务正在处理，请完成后再提交',409);
      assert(!this.recent(owner),'提交过于频繁，请稍后再试',429);
      assert(config.mode!=='requests'||this.dailyTasks()<config.globalDailyTasks,'今日全站 AI 使用次数已达上限，请明日再试',429);
      const available=this.readAvailable(owner,config,account);
      const unlimited=config.mode==='requests'&&account.exempt;
      const credits=unlimited?1:Math.min(1,available.remaining);
      assert(credits>=1,'可用额度不足，请等待明日额度或联系管理员',402);
      const daily=unlimited?1:Math.min(credits,available.daily),bonus=credits-daily;
      const policy={...config,price:config.rates[provider],unlimited} as Snapshot;
      this.db.prepare('UPDATE ai_accounts SET bonus_credits=bonus_credits-? WHERE owner_id=?').run(bonus,owner);
      this.db.prepare('INSERT INTO ai_budgets(id,owner_id,kind,provider,model,day,status,daily_reserved,bonus_reserved,credits,policy,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,owner,kind,provider,model,shanghaiDate(),'reserved',daily,bonus,0,JSON.stringify(policy),Date.now());
    });
    return id;
  }
  async begin(owner:string,kind:string,provider?:Provider):Promise<string>{
    return this.reserve(owner,kind,provider);
  }
  budget(id:string):BudgetRow{
    return this.db.prepare('SELECT * FROM ai_budgets WHERE id=?').get(id) as BudgetRow;
  }
  calls(id:string):ChargeRow[]{
    return this.db.prepare('SELECT status,cost_micros FROM ai_charges WHERE budget_id=?').all(id) as ChargeRow[];
  }
  async before(id:string,kind:string,material:unknown){
    const b=this.budget(id);
    assert(b?.status==='reserved','AI 任务额度不可用',409);
    const policy=JSON.parse(b.policy) as Snapshot;
    const current=await this.settings(),a=await this.account(b.owner_id);
    assert(!a.disabled,'此账号的 AI 调用已暂停',403);
    assert(Date.now()-b.created_at<policy.timeoutSeconds*1000,'本次任务已达到执行时限',429);
    assert(kind!=='reranker','付费重排序未配置计费规则，暂不可调用',503);
    assert(policy.mode==='requests'||current.rates[b.provider]?.model===b.model,'模型计费配置已变更，请重新提交',409);
    assert(modelConfig(b.provider).model===b.model,'模型已切换，请重新提交',409);
    assert(policy.mode==='requests'||JSON.stringify(current.rates[b.provider])===JSON.stringify(policy.price),'模型价格已调整，请重新提交',409);
    const calls=this.calls(id);
    const unlimited=policy.mode==='requests'&&current.mode==='requests'&&policy.unlimited===true&&a.exempt;
    assert(unlimited||calls.length<Math.min(policy.maxCalls,current.maxCalls),'已达到本次模型调用次数上限',429);
    assert(!calls.some(x=>x.status==='started'||policy.mode!=='requests'&&x.status==='unknown'),'上次模型用量未确认，暂不继续调用',409);
    const bytes=Buffer.byteLength(JSON.stringify(material),'utf8');
    assert(bytes<=Math.min(policy.maxInputBytes,current.maxInputBytes),'本次上下文过长，请缩短对话或减少材料后重试',413);
    const {output,estimated}=estimate(policy,current,b.kind,bytes);
    const callId=randomUUID();
    this.db.prepare("INSERT INTO ai_charges(id,budget_id,kind,status,estimated_micros,created_at) VALUES(?,?,?,?,?,?)").run(callId,id,kind,'started',estimated,Date.now());
    return {callId,maxOutputTokens:output,timeoutMs:Math.max(1,Math.min(policy.timeoutSeconds,current.timeoutSeconds)*1000-(Date.now()-b.created_at))};
  }
  async after(callId:string,usage:unknown,error?:unknown):Promise<void>{
    const call=this.db.prepare('SELECT c.status AS status,b.policy AS policy FROM ai_charges c JOIN ai_budgets b ON b.id=c.budget_id WHERE c.id=?').get(callId) as {status:string;policy:string}|undefined;
    if(!call||call.status!=='started')return;
    const result=charge(JSON.parse(call.policy) as Snapshot,usage,error);
    this.db.prepare('UPDATE ai_charges SET status=?,cost_micros=?,input_tokens=?,output_tokens=?,cached_tokens=?,finished_at=? WHERE id=?').run(result.status,result.cost??null,result.normalized?.input??null,result.normalized?.output??null,result.normalized?.cached??null,Date.now(),callId);
  }
  private recover(owner:string):void{
    // Match PostgreSQL's 11-minute grace period for calls without a task.
    // Commit recovery even if the next reservation is denied.
    write(this.db,()=>{
      const stale=this.db.prepare("SELECT id FROM ai_budgets WHERE owner_id=? AND status='reserved' AND created_at<?").all(owner,Date.now()-11*60_000) as {id:string}[];
      for(const {id} of stale)this.settleLocked(id);
    });
  }
  async settleIn(id:string):Promise<void>{
    write(this.db,()=>this.settleLocked(id));
  }
  private settleLocked(id:string):void{
    const b=this.budget(id);
    if(!b||b.status==='settled')return;
    const policy=JSON.parse(b.policy) as Snapshot;
    if(policy.mode!=='requests'&&this.db.prepare("SELECT 1 FROM ai_charges WHERE budget_id=? AND status IN ('started','unknown') LIMIT 1").get(id)){this.db.prepare("UPDATE ai_budgets SET status='review' WHERE id=?").run(id);return;}
    const attempted=this.db.prepare("SELECT 1 FROM ai_charges WHERE budget_id=? AND status<>'rejected' LIMIT 1").get(id)!==undefined;
    const credits=policy.mode==='requests'?(attempted?1:0):Math.min(b.daily_reserved+b.bonus_reserved,Math.ceil((this.db.prepare('SELECT coalesce(sum(cost_micros),0) AS n FROM ai_charges WHERE budget_id=?').get(id) as {n:number}).n*policy.creditsPerCny/1e6));
    const refund=b.bonus_reserved-Math.max(0,credits-b.daily_reserved);
    this.db.prepare('UPDATE ai_accounts SET bonus_credits=bonus_credits+? WHERE owner_id=?').run(refund,b.owner_id);
    this.db.prepare("UPDATE ai_budgets SET status='settled',credits=? WHERE id=?").run(credits,id);
  }
  async settle(id?:string|null):Promise<void>{
    if(id)await this.settleIn(id);
  }
  async summary(owner:string){
    this.recover(owner);
    const config=await this.settings(),a=await this.account(owner),available=await this.available(owner,config,a);
    const records=this.db.prepare('SELECT id,kind,model,status,daily_reserved+bonus_reserved AS reserved,credits,created_at FROM ai_budgets WHERE owner_id=? ORDER BY created_at DESC LIMIT 30').all(owner);
    const providers:Provider[]=['deepseek','chatgpt'];
    const models=Object.fromEntries(providers.map(p=>[p,config.mode==='requests'?Boolean(modelConfig(p).key):config.rates[p]?.model===modelConfig(p).model]));
    return {...available,unlimited:config.mode==='requests'&&a.exempt,dailyLimit:a.daily_credits??config.dailyCredits,taskLimit:config.mode==='requests'?1:config.taskCredits,mode:config.mode,disabled:a.disabled,models,records};
  }
}

export async function sqliteMeteredAnswer(owner:string,kind:string,provider:Provider,messages:unknown,signal:AbortSignal,onToken:(token:string)=>unknown,db?:DatabaseSync):Promise<{value:string;usage?:unknown}>{
  let ledger=db;
  if(!ledger){const {authDb}=await import('../../modules/auth/sqlite-session.repository.ts');ledger=authDb;}
  const billing=new SqliteBilling(ledger);
  assert(modelConfig(provider).key,'模型尚未配置 API Key',503);
  const id=await billing.begin(owner,kind,provider);
  let call;
  try{
    call=await billing.before(id,'answer',messages);
    const result=await answerWithModel(provider,messages,AbortSignal.any([signal,AbortSignal.timeout(call.timeoutMs)]),onToken,fetch,{maxOutputTokens:call.maxOutputTokens});
    await billing.after(call.callId,result.usage);
    return result;
  }catch(error){
    if(call)await billing.after(call.callId,error && typeof error==='object' && 'usage' in error?error.usage:undefined,error);
    throw error;
  }finally{await billing.settle(id);}
}
