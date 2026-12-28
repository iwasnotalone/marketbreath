import { Router } from 'express';
import {marketDataForJob} from './backtest-market-data.mjs';
import {requireAuth,sessionUser} from './auth.mjs';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import { mkdirSync,readFileSync,readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {answerWithModel,modelConfig,modelOptions} from './chat-models.mjs';
import {meteredAnswer} from './platform/billing.mjs';
import { ResearchStore } from './research-store.mjs';
import {resolveStock,conversationHistory,ruleReply,chatSystemPrompt} from './chat-context.mjs';
import {mainBoardPattern,analysisPattern,analysisScope} from './stock-scope.mjs';
import {calculateAi} from './ai-backtest.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dataDir=process.env.DATA_DIR || path.join(root,'data');mkdirSync(dataDir,{recursive:true});
const store=new ResearchStore(path.join(dataDir,'research.sqlite'));store.recover();
const symbol=z.string().regex(mainBoardPattern,'回测目前仅支持沪深主板普通 A 股代码');
const analysisSymbol=z.string().regex(analysisPattern,`股票分析支持${analysisScope}代码`);
const date=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v,'日期无效');
const common={symbol,capital:z.number().min(1000).max(100000000)};
export const analysisSchema=z.object({...common,symbol:analysisSymbol,asOf:date,riskPct:z.number().min(0.1).max(2),question:z.string().trim().min(1).max(2000),conversationId:z.string().uuid()});
import {backtestSchema} from './platform/schemas.mjs';
export {backtestSchema};
const router=Router();const queue=[];let active=null;
const modelReady=(provider)=>Boolean(modelConfig(provider).key);
const modelName=(provider)=>modelConfig(provider).model;
const broadcast=(id,type,payload)=>store.event(id,type,payload);
function cachedUniverse(){try{const directory=path.join(dataDir,'research-cache');const file=readdirSync(directory).filter(x=>/^universe-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().at(-1);return file?JSON.parse(readFileSync(path.join(directory,file),'utf8')):[];}catch{return [];}}
const chatSchema=z.object({modelProvider:z.enum(['deepseek','chatgpt']).optional(),question:z.string().trim().min(1).max(2000),conversationId:z.string().uuid(),symbol:z.union([analysisSymbol,z.literal('')]).optional(),asOf:date.optional(),capital:z.number().min(1000).max(100000000).optional(),riskPct:z.number().min(0.1).max(2).optional()});

function calculate(job,signal){return new Promise((resolve,reject)=>{
  const child=spawn(process.env.PYTHON_BIN || (process.platform==='win32'?'python':'python3'),[path.join(root,'scripts/research_worker.py')],{cwd:root,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',DATA_DIR:dataDir},stdio:['pipe','pipe','pipe']});
  let result,error,stderr='';const abort=()=>child.kill();signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>{error='行情采集或计算超时（180 秒）';child.kill();},180000);
  createInterface({input:child.stdout}).on('line',line=>{try{const event=JSON.parse(line);if(event.event==='result')result=event.result;else if(event.event==='error')error=event.message;else if(event.event==='progress')broadcast(job.id,'progress',{message:event.message});}catch{/* Upstream progress output is not a product event. */}});
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-4000);});
  child.on('error',err=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(new Error('无法启动 Python，请检查 PYTHON_BIN 与依赖：'+err.message));});
  child.on('close',code=>{clearTimeout(timer);signal.removeEventListener('abort',abort);if(signal.aborted)return reject(new Error('任务已取消'));if(code!==0||!result){console.error('Python job failed',job.id,stderr);return reject(new Error(error || 'Python 计算失败，请查看服务日志'));}resolve(result);});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({kind:job.kind,input:job.input}));
});}

async function interpret(job,result,signal){
  const history=conversationHistory(store.conversationJobs(job.input.conversationId),job);
  const {chart,...facts}=result;
  const response=await meteredAnswer(job.ownerId,'analysis',job.input.modelProvider,[
    {role:'system',content:chatSystemPrompt+' 如提供了规则检查结果，不得改变检查结论；仓位只基于提供的资金与空仓假设。'},
    ...history.flatMap(turn=>[{role:'user',content:turn.question},{role:'assistant',content:`[此前分析对象 ${turn.symbol||'未指定'}，数据日期 ${turn.asOf||'未查询'}]\n${turn.answer}`}]),
    {role:'user',content:JSON.stringify({question:job.input.question,computedFacts:facts})}
  ],signal,text=>broadcast(job.id,'token',{text}));
  return response.value;
}

async function pump(){
  if(active||!queue.length)return;
  const id=queue.shift(),job=store.get(id);if(job?.status!=='queued')return pump();
  const controller=new AbortController();active={id,controller};store.update(id,'running');broadcast(id,'progress',{message:'任务已开始'});
  try{
    if(job.kind==='analysis'&&job.input.clarification){const result={type:'message',aiMode:'rules',narrative:job.input.clarification};store.update(id,'completed',result);broadcast(id,'completed',{job:store.get(id)});return;}
    const chatting=job.kind==='analysis'&&job.input.mode==='chat';
    if(chatting&&!modelReady(job.input.modelProvider))throw new Error('所选模型服务尚未配置。');
    const result=chatting?{type:'message'}:job.kind==='backtest'&&job.input.strategyType==='ai'?await calculateAi(job,controller.signal,message=>broadcast(id,'progress',{message})):await calculate(job,controller.signal);
    if(job.kind==='analysis'){
      broadcast(id,'analysis',{result});
      result.aiMode=modelReady(job.input.modelProvider)?modelConfig(job.input.modelProvider).id:'rules';
      if(modelReady(job.input.modelProvider)){
        broadcast(id,'progress',{message:chatting?'正在结合对话生成回复':'确定性计算完成，所选模型正在解释结果'});
        try{result.narrative=await interpret(job,result,controller.signal);result.model=modelName(job.input.modelProvider);}
        catch(error){if(controller.signal.aborted||chatting)throw error;result.aiMode='rules';result.modelError='所选模型调用失败，保留程序计算结果；请检查服务端配置或额度';broadcast(id,'model_error',{message:result.modelError});console.error('Model failed',job.id,error?.message);}
      }
      if(!result.narrative)result.narrative=ruleReply(job.input.question,result);
    }
    if(controller.signal.aborted)throw new Error('任务已取消');
    store.update(id,'completed',result);broadcast(id,'completed',{job:store.get(id)});
  }catch(error){const cancelled=controller.signal.aborted;store.update(id,cancelled?'cancelled':'failed',null,cancelled?'用户取消了任务':error.message);broadcast(id,cancelled?'cancelled':'failed',{message:cancelled?'任务已取消':error.message});}
  finally{active=null;void pump();}
}

router.use(requireAuth);
router.get('/stats',(req,res)=>res.json({conversations:store.db.prepare('SELECT count(*) AS n FROM conversations WHERE owner_id=?').get(req.user.id).n,analysis:store.db.prepare("SELECT count(*) AS n FROM jobs WHERE owner_id=? AND kind='analysis'").get(req.user.id).n,backtests:store.db.prepare("SELECT count(*) AS n FROM jobs WHERE owner_id=? AND kind='backtest'").get(req.user.id).n}));
router.get('/capabilities',(_req,res)=>res.json({models:modelOptions(),knowledge:true,knowledgeIndexing:false,stack:'sqlite',modelConfigured:modelReady(),model:modelName(),provider:'DeepSeek',dataSource:'AKShare',mode:'after-close',maxConcurrentJobs:1}));
router.get('/conversations',(req,res)=>res.json({conversations:store.conversations(req.user.id)}));
router.use('/conversations/:id',(req,res,next)=>{const c=store.conversation(req.params.id);if(c&&c.ownerId!==req.user.id)return res.status(404).json({error:'Conversation not found'});next();});
router.use('/jobs/:id',(req,res,next)=>{const j=store.get(req.params.id);if(!j||j.ownerId!==req.user.id)return res.status(404).json({error:'Task not found'});next();});
router.get('/conversations/:id',(req,res)=>{if(!z.string().uuid().safeParse(req.params.id).success)return res.status(400).json({error:'会话编号无效'});res.json({conversation:store.conversation(req.params.id),jobs:store.conversationJobs(req.params.id)});});
router.get('/jobs',(req,res)=>{if(!['analysis','backtest'].includes(req.query.kind))return res.status(400).json({error:'任务类型无效'});res.json({jobs:store.list(req.query.kind,req.user.id)});});
router.get('/jobs/:id',(req,res)=>{const job=store.get(req.params.id);if(!job)return res.status(404).json({error:'任务不存在'});res.json(job);});
router.get('/jobs/:id/market-data',async(req,res)=>{try{res.json(await marketDataForJob(store.get(req.params.id)));}catch(e){res.status(e.status||500).json({error:e.message});}});
router.get('/jobs/:id/events',(req,res)=>{
  if(!store.get(req.params.id))return res.status(404).json({error:'任务不存在'});
  res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();
  let cursor=Number(req.get('Last-Event-ID')||0);if(!Number.isSafeInteger(cursor)||cursor<0)cursor=0;
  const send=()=>{if(!sessionUser(req)){clearInterval(timer);res.end();return;}for(const event of store.events(req.params.id,cursor)){res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);cursor=event.seq;}if(['completed','failed','cancelled'].includes(store.get(req.params.id)?.status)){clearInterval(timer);res.end();}};
  const timer=setInterval(()=>{send();if(!res.writableEnded)res.write(': heartbeat\n\n');},500);send();req.on('close',()=>clearInterval(timer));
});
router.use((req,res,next)=>{
  if(!req.is('application/json'))return res.status(415).json({error:'请使用 JSON 请求'});
  const origin=req.get('Origin');if(origin){let host;try{host=new URL(origin).hostname;}catch{return res.status(403).json({error:'来源无效'});}if(host!==req.hostname)return res.status(403).json({error:'不接受跨站写入'});}
  next();
});
router.post('/analysis',(req,res)=>submit('analysis',analysisSchema,req,res));
router.post('/chat',(req,res)=>{
  const parsed=chatSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:parsed.error.issues.map(x=>x.message).join('；')});
  const body=parsed.data;
  const existing=store.conversation(body.conversationId);if(existing&&existing.ownerId!==req.user.id)return res.status(404).json({error:"Conversation not found"});
  if(store.conversationJobs(body.conversationId).some(x=>['queued','running'].includes(x.status)))return res.status(409).json({error:'当前会话还有回复正在生成，请等待或停止后再发送'});
  if(queue.length>=4)return res.status(429).json({error:'任务队列已满，请稍后重试'});
  const saved=store.conversation(body.conversationId)?.context||{};
  const resolution=resolveStock(body.question,body.symbol||saved.symbol,cachedUniverse());
  const input={modelProvider:body.modelProvider||saved.modelProvider||'deepseek',question:body.question,conversationId:body.conversationId,asOf:body.asOf||saved.asOf||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),capital:body.capital??saved.capital??100000,riskPct:body.riskPct??saved.riskPct??0.5,...resolution};
  store.saveConversation(body.conversationId,{...input,symbol:input.symbol||saved.symbol||''},req.user.id);
  const id=store.create('analysis',input,req.user.id);broadcast(id,'queued',{message:input.clarification?'正在确认分析对象':'正在准备行情与对话上下文'});queue.push(id);void pump();res.status(202).json(store.get(id));
});
router.post('/backtests',(req,res)=>submit('backtest',backtestSchema,req,res));
function submit(kind,schema,req,res){
  const parsed=schema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:parsed.error.issues.map(x=>x.message).join('；')});
  if(queue.length>=4)return res.status(429).json({error:'任务队列已满，请等待当前任务完成'});
  if(kind==='analysis'){const existing=store.conversation(parsed.data.conversationId);if(existing&&existing.ownerId!==req.user.id)return res.status(404).json({error:'Conversation not found'});store.saveConversation(parsed.data.conversationId,parsed.data,req.user.id);}
  const id=store.create(kind,parsed.data,req.user.id);broadcast(id,'queued',{message:'任务已保存，等待计算'});queue.push(id);void pump();res.status(202).json(store.get(id));
}
router.post('/jobs/:id/cancel',(req,res)=>{const job=store.get(req.params.id);if(!job)return res.status(404).json({error:'任务不存在'});if(active?.id===job.id){active.controller.abort();}else if(job.status==='queued'){store.update(job.id,'cancelled',null,'用户取消');broadcast(job.id,'cancelled',{message:'任务已取消'});}res.json({ok:true});});
export default router;
