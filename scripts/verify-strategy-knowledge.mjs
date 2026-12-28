// Explicit integration check: uses the configured model and real AKShare backtest worker.
import dotenv from 'dotenv';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
dotenv.config({path:'.env.native.local',quiet:true});
const db=new pg.Pool({connectionString:process.env.DATABASE_URL});
const base='http://127.0.0.1:3001';let cookie='';
async function api(path,body){const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-App-Request':'stock-web',Cookie:cookie},...(body?{body:JSON.stringify(body)}:{})});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const data=await response.json();assert.ok(response.ok,`${path}: ${JSON.stringify(data)}`);return data;}
let owner,conversationId,sourceJobId,strategyId;
try{
  const credentials={phone:'137'+String(Math.floor(Math.random()*1e8)).padStart(8,'0'),password:randomUUID()};
  await api('/api/auth/register',credentials);
  owner=(await api('/api/auth/login',credentials)).user.id;
  conversationId=randomUUID();sourceJobId=randomUUID();
  await db.query('INSERT INTO app_conversations(id,owner_id,title,context) VALUES($1,$2,$3,$4)',[conversationId,owner,'功能联调测试对话',{}]);
  await db.query("INSERT INTO agent_tasks(id,owner_id,kind,status,input,result,trace_id,idempotency_key) VALUES($1,$2,'analysis','completed',$3,$4,$5,$5)",[sourceJobId,owner,{conversationId,question:'请整理这套测试参数',modelProvider:'deepseek',symbol:'000001'},{type:'message',aiMode:'deepseek',narrative:'仅用于软件联调的假设策略，非市场报价：000001，买入触发价12元，卖出触发价15元，止损价10元，最长持仓5个交易日，仓位20%。收盘后判断，次日开盘执行。关注跳空和手续费，不保证收益。'},randomUUID()]);
  console.log('Verifying configured model: strategy generation and conversation summary…');
  const [generated,summary]=await Promise.all([api('/api/strategies/draft',{sourceJobId}),api('/api/knowledge/draft',{conversationId,mode:'summary'})]);
  assert.equal(generated.draft.buyPrice,12);assert.equal(generated.draft.sellPrice,15);assert.equal(generated.draft.stopLoss,10);assert.ok(summary.content.length>20);
  const strategy=await api('/api/strategies',generated.draft);strategyId=strategy.id;
  console.log(JSON.stringify({generation:'passed',summary:'passed',saved:'passed'}));
  const job=await api('/api/research/backtests',{strategyId,symbol:'600000',buyPrice:12,capital:100000,start:'2026-10-12',end:'2026-12-10',commissionBps:3,stampTaxBps:5,slippageBps:5});
  assert.equal(job.input.strategyType,'winrate');assert.equal(job.input.symbol,'000001');assert.equal(job.input.buyPrice,12);
  console.log('Saved strategy snapshot verified; waiting for real backtest worker…');
  let result=job;
  for(let i=0;i<100&&!['completed','failed','cancelled'].includes(result.status);i++){await new Promise(r=>setTimeout(r,2000));result=await api('/api/research/jobs/'+job.id);if(i%10===0)console.log('Backtest status: '+result.status);}
  assert.equal(result.status,'completed',result.error||'Backtest timed out');assert.equal(result.result.engineVersion,'price-winrate-1.2.0');
  console.log(JSON.stringify({backtest:'passed',source:result.result.source,days:result.result.metrics.tradingDays,trades:result.result.trades.length}));
}finally{
  if(strategyId)await db.query('DELETE FROM trading_strategies WHERE id=$1 AND owner_id=$2',[strategyId,owner]);
  if(sourceJobId)await db.query('DELETE FROM agent_tasks WHERE id=$1 AND owner_id=$2',[sourceJobId,owner]);
  if(conversationId)await db.query('DELETE FROM app_conversations WHERE id=$1 AND owner_id=$2',[conversationId,owner]);
  if(cookie)await api('/api/auth/logout',{});await db.end();
}
