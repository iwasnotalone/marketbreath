import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {pool,transaction} from './db.mjs';
import {assert,enabled} from './config.mjs';
import {modelConfig,answerWithModel} from '../chat-models.mjs';

const rate=z.object({model:z.string().min(1).max(100),input:z.number().min(0).max(100000),output:z.number().min(0).max(100000),cached:z.number().min(0).max(100000)});
export const settingsSchema=z.object({mode:z.enum(['requests','cost']).default('requests'),globalDailyTasks:z.number().int().min(0).max(100000).default(500),dailyCredits:z.number().int().min(0).max(100000),taskCredits:z.number().int().min(1).max(100000),globalDailyCny:z.number().min(0).max(1000000),creditsPerCny:z.number().int().min(1).max(100000),maxCalls:z.number().int().min(1).max(7),maxOutputTokens:z.number().int().min(128).max(8000),maxLabScriptTokens:z.number().int().min(128).max(8000).optional(),maxInputBytes:z.number().int().min(1000).max(300000),timeoutSeconds:z.number().int().min(30).max(600),backtestsPerDay:z.number().int().min(0).max(1000),rates:z.object({deepseek:rate.optional(),chatgpt:rate.optional()})});
export const billingEnabled=enabled;
export function normalizeUsage(u){
  if(!u)return null;
  const input=u.input_tokens??u.prompt_tokens,output=u.output_tokens??u.completion_tokens;
  const cached=u.input_tokens_details?.cached_tokens??u.prompt_tokens_details?.cached_tokens??u.input_token_details?.cache_read??u.prompt_cache_hit_tokens??0;
  if(![input,output,cached].every(x=>Number.isSafeInteger(x)&&x>=0)||cached>input)return null;
  return {input,output,cached};
}
export function usageCost(usage,price){return Math.ceil((usage.input-usage.cached)*price.input+usage.cached*price.cached+usage.output*price.output);}
export class Billing {
  constructor(db=pool){this.db=db;}
  async locked(fn){return transaction(async c=>{await c.query('SELECT pg_advisory_xact_lock(72260402)');return fn(c);},this.db);}
  async settings(c=this.db){return (await c.query('SELECT config FROM ai_settings WHERE id=1')).rows[0].config;}
  async account(c,owner){await c.query('INSERT INTO ai_accounts(owner_id) VALUES($1) ON CONFLICT DO NOTHING',[owner]);return (await c.query("SELECT a.*, (a.request_exempt AND NOT a.disabled AND u.role='admin') AS exempt FROM ai_accounts a JOIN app_users u ON u.id=a.owner_id WHERE a.owner_id=$1",[owner])).rows[0];}
  async available(c,owner,config,account){
    const used=(await c.query("SELECT coalesce(sum(CASE WHEN status='settled' THEN least(credits,daily_reserved) ELSE daily_reserved END),0)::int AS used FROM ai_budgets WHERE owner_id=$1 AND day=(now() AT TIME ZONE 'Asia/Shanghai')::date",[owner])).rows[0].used;
    const daily=Math.max(0,(account.daily_credits??config.dailyCredits)-used);
    return {daily,bonus:account.bonus_credits,remaining:daily+account.bonus_credits};
  }
  // Caller holds the same global transaction lock used for all reservations and settlements.
  async reserve(c,owner,kind,provider='deepseek',taskId=null){
    const config=await this.settings(c),account=await this.account(c,owner),model=modelConfig(provider).model;
    assert(!account.disabled,'此账号的 AI 调用已暂停，请联系管理员',403);
    const price=config.rates[provider];
    assert(config.mode==='requests'||price?.model===model,'该模型尚未配置计费单价，请管理员在「用量与额度」中设置后使用',503);
    assert(!(await c.query("SELECT 1 FROM ai_budgets WHERE owner_id=$1 AND status='reserved' LIMIT 1",[owner])).rowCount,'已有 AI 任务正在处理，请完成后再提交',409);
    assert(!(await c.query("SELECT 1 FROM ai_budgets WHERE owner_id=$1 AND created_at>now()-interval '3 seconds' LIMIT 1",[owner])).rowCount,'提交过于频繁，请稍后再试',429);
    const available=await this.available(c,owner,config,account);
    const unlimited=config.mode==='requests'&&account.exempt;
    const credits=unlimited?1:Math.min(config.mode==='requests'?1:config.taskCredits,available.remaining);assert(credits>=1,'可用额度不足，请等待明日额度或联系管理员',402);
    const micros=config.mode==='requests'?0:Math.floor(credits*1e6/config.creditsPerCny);
    if(config.mode==='requests'){
      const count=Number((await c.query("SELECT count(*) AS n FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date")).rows[0].n);
      assert(count<config.globalDailyTasks,'今日全站 AI 使用次数已达上限，请明日再试',429);
    }
    const used=Number((await c.query("SELECT coalesce(sum(CASE WHEN status='settled' THEN cost_micros ELSE greatest(reserved_micros,cost_micros) END),0) AS used FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date OR status IN ('reserved','review')")).rows[0].used);
    assert(config.mode==='requests'||used+micros<=Math.floor(config.globalDailyCny*1e6),'今日 AI 总预算已达上限，请稍后再试',429);
    const daily=unlimited?1:Math.min(credits,available.daily),bonus=credits-daily,id=randomUUID();
    await c.query('UPDATE ai_accounts SET bonus_credits=bonus_credits-$2 WHERE owner_id=$1',[owner,bonus]);
    await c.query('INSERT INTO ai_budgets(id,owner_id,task_id,kind,provider,model,daily_reserved,bonus_reserved,reserved_micros,policy) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,owner,taskId,kind,provider,model,daily,bonus,micros,{...config,price,unlimited}]);
    return id;
  }
  async begin(owner,kind,provider){return this.locked(c=>this.reserve(c,owner,kind,provider));}
  async before(id,kind,material){return this.locked(async c=>{
    const b=(await c.query('SELECT * FROM ai_budgets WHERE id=$1',[id])).rows[0];assert(b?.status==='reserved','AI 任务额度不可用',409);
    const current=await this.settings(c),a=await this.account(c,b.owner_id);
    assert(!a.disabled,'此账号的 AI 调用已暂停',403);
    assert(Date.now()-new Date(b.created_at).getTime()<b.policy.timeoutSeconds*1000,'本次任务已达到执行时限',429);
    assert(kind!=='reranker','付费重排序未配置计费规则，暂不可调用',503);
    assert(b.policy.mode==='requests'||current.rates[b.provider]?.model===b.model,'模型计费配置已变更，请重新提交',409);
    assert(modelConfig(b.provider).model===b.model,'模型已切换，请重新提交',409);
    assert(b.policy.mode==='requests'||JSON.stringify(current.rates[b.provider])===JSON.stringify(b.policy.price),'模型价格已调整，请重新提交',409);
    const calls=(await c.query('SELECT status,estimated_micros,cost_micros FROM ai_charges WHERE budget_id=$1',[id])).rows;
    const unlimited=b.policy.mode==='requests'&&current.mode==='requests'&&b.policy.unlimited===true&&a.exempt;
    assert(unlimited||calls.length<Math.min(b.policy.maxCalls,current.maxCalls),'已达到本次模型调用次数上限',429);
    assert(!calls.some(x=>x.status==='started'||b.policy.mode!=='requests'&&x.status==='unknown'),'上次模型用量未确认，暂不继续调用',409);
    const bytes=Buffer.byteLength(JSON.stringify(material),'utf8');assert(bytes<=Math.min(b.policy.maxInputBytes,current.maxInputBytes),'本次上下文过长，请缩短对话或减少材料后重试',413);
    // UTF-8 byte count plus protocol allowance is a conservative input-token budget, not reported usage.
    const limit=policy=>b.kind==='lab_script'?(policy.maxLabScriptTokens??policy.maxOutputTokens):policy.maxOutputTokens;
    const output=Math.min(limit(b.policy),limit(current));
    const estimated=b.policy.mode==='requests'?0:Math.ceil((bytes+4096)*Math.max(b.policy.price.input,b.policy.price.cached)+output*b.policy.price.output);
    const spent=calls.reduce((n,x)=>n+Number(x.cost_micros||0),0);
    assert(spent+estimated<=Number(b.reserved_micros),'本次剩余积分不足以覆盖下一次模型调用，请缩短问题或联系管理员提高单次额度',402);
    const global=Number((await c.query("SELECT coalesce(sum(CASE WHEN status='settled' THEN cost_micros ELSE greatest(reserved_micros,cost_micros) END),0) AS n FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date OR status IN ('reserved','review')")).rows[0].n);
    assert(b.policy.mode==='requests'||global<=current.globalDailyCny*1e6,'今日 AI 总预算已达上限',429);
    const callId=randomUUID();await c.query("INSERT INTO ai_charges(id,budget_id,kind,status,estimated_micros) VALUES($1,$2,$3,'started',$4)",[callId,id,kind,estimated]);
    return {callId,maxOutputTokens:output,timeoutMs:Math.max(1,Math.min(b.policy.timeoutSeconds,current.timeoutSeconds)*1000-(Date.now()-new Date(b.created_at).getTime()))};
  });}
  async after(callId,usage,error){return this.locked(async c=>{
    const call=(await c.query('SELECT c.*,b.policy FROM ai_charges c JOIN ai_budgets b ON b.id=c.budget_id WHERE c.id=$1',[callId])).rows[0];if(!call||call.status!=='started')return;
    const normalized=normalizeUsage(usage),rejected=error?.definitive===true;
    const status=normalized?'completed':rejected?'rejected':'unknown',cost=call.policy.mode==='requests'?0:normalized?usageCost(normalized,call.policy.price):rejected?0:null;
    await c.query('UPDATE ai_charges SET status=$2,usage=$3,cost_micros=$4,input_tokens=$5,output_tokens=$6,cached_tokens=$7,finished_at=now() WHERE id=$1',[callId,status,usage||null,cost,normalized?.input??null,normalized?.output??null,normalized?.cached??null]);
    await c.query('UPDATE ai_budgets SET cost_micros=(SELECT coalesce(sum(cost_micros),0) FROM ai_charges WHERE budget_id=$1) WHERE id=$1',[call.budget_id]);
  });}
  async settleIn(c,id){
    const b=(await c.query('SELECT * FROM ai_budgets WHERE id=$1',[id])).rows[0];if(!b||b.status==='settled')return;
    if(b.policy.mode!=='requests'&&(await c.query("SELECT 1 FROM ai_charges WHERE budget_id=$1 AND status IN ('started','unknown')",[id])).rowCount){await c.query("UPDATE ai_budgets SET status='review' WHERE id=$1",[id]);return;}
    const cost=Number((await c.query('SELECT coalesce(sum(cost_micros),0) AS n FROM ai_charges WHERE budget_id=$1',[id])).rows[0].n);
    const attempted=(await c.query("SELECT 1 FROM ai_charges WHERE budget_id=$1 AND status<>'rejected' LIMIT 1",[id])).rowCount>0;
    const credits=b.policy.mode==='requests'?(attempted?1:0):Math.min(b.daily_reserved+b.bonus_reserved,Math.ceil(cost*b.policy.creditsPerCny/1e6));
    const refund=b.bonus_reserved-Math.max(0,credits-b.daily_reserved);
    await c.query('UPDATE ai_accounts SET bonus_credits=bonus_credits+$2 WHERE owner_id=$1',[b.owner_id,refund]);
    await c.query("UPDATE ai_budgets SET status='settled',credits=$2,cost_micros=$3,finished_at=now() WHERE id=$1",[id,credits,cost]);
  }
  async settle(id){if(id)await this.locked(c=>this.settleIn(c,id));}
  async recover(){return this.locked(async c=>{
    const rows=(await c.query("SELECT b.id FROM ai_budgets b LEFT JOIN agent_tasks t ON t.id=b.task_id WHERE b.status='reserved' AND ((b.task_id IS NOT NULL AND (t.status IN ('completed','failed','cancelled','needs_review') OR t.id IS NULL)) OR (b.task_id IS NULL AND b.created_at<now()-interval '11 minutes'))")).rows;
    for(const r of rows)await this.settleIn(c,r.id);
  });}
  async summary(owner){return this.locked(async c=>{
    const config=await this.settings(c),a=await this.account(c,owner),available=await this.available(c,owner,config,a);
    const records=(await c.query('SELECT id,task_id,kind,provider,model,status,daily_reserved+bonus_reserved AS reserved,credits,created_at FROM ai_budgets WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 30',[owner])).rows;
    return {...available,unlimited:config.mode==='requests'&&a.exempt,dailyLimit:a.daily_credits??config.dailyCredits,taskLimit:config.mode==='requests'?1:config.taskCredits,mode:config.mode,disabled:a.disabled,models:Object.fromEntries(['deepseek','chatgpt'].map(p=>[p,config.mode==='requests'?Boolean(modelConfig(p).key):config.rates[p]?.model===modelConfig(p).model])),records};
  });}
}
export const billing=new Billing();
export async function meteredAnswer(owner,kind,provider,messages,signal,onToken){
  if(!enabled)return answerWithModel(provider,messages,signal,onToken,fetch,kind==='lab_script'?{maxOutputTokens:8000}:{});
  assert(modelConfig(provider).key,'模型尚未配置 API Key',503);
  const id=await billing.begin(owner,kind,provider);let call;
  try{
    call=await billing.before(id,'answer',messages);
    const result=await answerWithModel(provider,messages,AbortSignal.any([signal,AbortSignal.timeout(call.timeoutMs)]),onToken,fetch,{maxOutputTokens:call.maxOutputTokens});
    await billing.after(call.callId,result.usage);return result;
  }catch(error){if(call)await billing.after(call.callId,error.usage,error);throw error;}
  finally{await billing.settle(id);}
}