import {pool,transaction} from '../../platform/db.mjs';
import type {Client} from './billing.repository.ts';
import type {Provider,Settings,Snapshot,charge} from './policy.ts';

export type Account={daily_credits:number|null;bonus_credits:number;disabled:boolean;exempt:boolean};
type Budget={owner_id:string;kind:string;provider:Provider;model:string;status:string;created_at:Date;
  policy:Snapshot;reserved_micros:string;daily_reserved:number;bonus_reserved:number};
type Call={status:string;cost_micros:string|null};
type Reservation={id:string;owner:string;taskId:string|null;kind:string;provider:Provider;model:string;
  daily:number;bonus:number;micros:number;policy:Settings & Pick<Snapshot,'price'|'unlimited'>};
export interface Database extends Client {connect():Promise<Client & {release():void}>}
export const database:Database=pool;
export function locked<T>(db:Database,fn:(c:Client)=>Promise<T>):Promise<T>{
  return transaction(async (c:Client)=>{
    await c.query('SELECT pg_advisory_xact_lock(72260402)');
    return fn(c);
  },db);
}
export async function settings(c:Client){
  return (await c.query<{config:Settings}>('SELECT config FROM ai_settings WHERE id=1')).rows[0].config;
}
export async function account(c:Client,owner:string){
  await c.query('INSERT INTO ai_accounts(owner_id) VALUES($1) ON CONFLICT DO NOTHING',[owner]);
  return (await c.query<Account>("SELECT a.*, (a.request_exempt AND NOT a.disabled AND u.role='admin') AS exempt FROM ai_accounts a JOIN app_users u ON u.id=a.owner_id WHERE a.owner_id=$1",[owner])).rows[0];
}
export async function dailyUsed(c:Client,owner:string){
  return (await c.query<{used:number}>("SELECT coalesce(sum(CASE WHEN status='settled' THEN least(credits,daily_reserved) ELSE daily_reserved END),0)::int AS used FROM ai_budgets WHERE owner_id=$1 AND day=(now() AT TIME ZONE 'Asia/Shanghai')::date",[owner])).rows[0].used;
}
export async function active(c:Client,owner:string){
  return (await c.query("SELECT 1 FROM ai_budgets WHERE owner_id=$1 AND status='reserved' LIMIT 1",[owner])).rowCount;
}
export async function recent(c:Client,owner:string){
  return (await c.query("SELECT 1 FROM ai_budgets WHERE owner_id=$1 AND created_at>now()-interval '3 seconds' LIMIT 1",[owner])).rowCount;
}
export async function dailyTasks(c:Client){
  return Number((await c.query<{n:string}>("SELECT count(*) AS n FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date")).rows[0].n);
}
export async function exposure(c:Client){
  return Number((await c.query<{used:string}>("SELECT coalesce(sum(CASE WHEN status='settled' THEN cost_micros ELSE greatest(reserved_micros,cost_micros) END),0) AS used FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date OR status IN ('reserved','review')")).rows[0].used);
}
export async function reserve(c:Client,{owner,bonus,id,taskId,kind,provider,model,daily,micros,policy}:Reservation){
  await c.query('UPDATE ai_accounts SET bonus_credits=bonus_credits-$2 WHERE owner_id=$1',[owner,bonus]);
  await c.query('INSERT INTO ai_budgets(id,owner_id,task_id,kind,provider,model,daily_reserved,bonus_reserved,reserved_micros,policy) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,owner,taskId,kind,provider,model,daily,bonus,micros,policy]);
}
export async function budget(c:Client,id:string){
  return (await c.query<Budget>('SELECT * FROM ai_budgets WHERE id=$1',[id])).rows[0];
}
export async function calls(c:Client,id:string){
  return (await c.query<Call>('SELECT status,estimated_micros,cost_micros FROM ai_charges WHERE budget_id=$1',[id])).rows;
}
export async function start(c:Client,callId:string,id:string,kind:string,estimated:number){
  await c.query("INSERT INTO ai_charges(id,budget_id,kind,status,estimated_micros) VALUES($1,$2,$3,'started',$4)",[callId,id,kind,estimated]);
}
export async function call(c:Client,id:string){
  return (await c.query<Call & {budget_id:string;policy:Snapshot}>('SELECT c.*,b.policy FROM ai_charges c JOIN ai_budgets b ON b.id=c.budget_id WHERE c.id=$1',[id])).rows[0];
}
export async function finish(c:Client,id:string,budgetId:string,{status,usage,cost,normalized}:ReturnType<typeof charge>){
  await c.query('UPDATE ai_charges SET status=$2,usage=$3,cost_micros=$4,input_tokens=$5,output_tokens=$6,cached_tokens=$7,finished_at=now() WHERE id=$1',[id,status,usage||null,cost,normalized?.input??null,normalized?.output??null,normalized?.cached??null]);
  await c.query('UPDATE ai_budgets SET cost_micros=(SELECT coalesce(sum(cost_micros),0) FROM ai_charges WHERE budget_id=$1) WHERE id=$1',[budgetId]);
}
export async function unresolved(c:Client,id:string){
  return (await c.query("SELECT 1 FROM ai_charges WHERE budget_id=$1 AND status IN ('started','unknown')",[id])).rowCount;
}
export async function review(c:Client,id:string){
  await c.query("UPDATE ai_budgets SET status='review' WHERE id=$1",[id]);
}
export async function totals(c:Client,id:string){
  const cost=Number((await c.query<{n:string}>('SELECT coalesce(sum(cost_micros),0) AS n FROM ai_charges WHERE budget_id=$1',[id])).rows[0].n);
  const attempted=((await c.query("SELECT 1 FROM ai_charges WHERE budget_id=$1 AND status<>'rejected' LIMIT 1",[id])).rowCount??0)>0;
  return {cost,attempted};
}
export async function settle(c:Client,id:string,owner:string,refund:number,credits:number,cost:number){
  await c.query('UPDATE ai_accounts SET bonus_credits=bonus_credits+$2 WHERE owner_id=$1',[owner,refund]);
  await c.query("UPDATE ai_budgets SET status='settled',credits=$2,cost_micros=$3,finished_at=now() WHERE id=$1",[id,credits,cost]);
}
export async function abandoned(c:Client){
  return (await c.query<{id:string}>("SELECT b.id FROM ai_budgets b LEFT JOIN agent_tasks t ON t.id=b.task_id WHERE b.status='reserved' AND ((b.task_id IS NOT NULL AND (t.status IN ('completed','failed','cancelled','needs_review') OR t.id IS NULL)) OR (b.task_id IS NULL AND b.created_at<now()-interval '11 minutes'))")).rows;
}
export async function records(c:Client,owner:string){
  return (await c.query('SELECT id,task_id,kind,provider,model,status,daily_reserved+bonus_reserved AS reserved,credits,created_at FROM ai_budgets WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 30',[owner])).rows;
}
