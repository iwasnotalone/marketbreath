import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {pool} from './db.mjs';
import {store,jobView} from './store.mjs';
import {requireAuth,sessionUser,protectWrite} from './auth.mjs';
import {rateLimit,cache} from './redis.mjs';
import {assert,terminal,AppError,rerankMethod} from './config.mjs';
import {uuid,chatSchema,backtestSchema,knowledgeSchema} from './schemas.mjs';
import {modelOptions,modelConfig} from '../chat-models.mjs';
import {resolveStock} from '../chat-context.mjs';
import {marketDataForJob} from '../backtest-market-data.mjs';
const dataDir=process.env.DATA_DIR||path.resolve('data');
export const researchRouter=Router();export const knowledgeRouter=Router();
for(const router of [researchRouter,knowledgeRouter]){router.use(requireAuth,protectWrite);router.use(async(req,_res,next)=>{if(req.method==='POST'&&!await rateLimit('write:'+req.user.id,30,60))throw new AppError('提交过于频繁，请稍后重试',429);next();});}
import {registerMemory} from './research-memory.mjs';
registerMemory(researchRouter,pool);
researchRouter.get('/capabilities',(_req,res)=>res.json({researchMemory:true,recall:true,answerRating:true,models:modelOptions(),stack:'postgres',knowledge:true,knowledgeIndexing:true,retrievalMethod:'keyword',rerankMethod,embeddingModel:process.env.EMBEDDING_MODEL||'Xenova/bge-small-zh-v1.5',modelConfigured:Boolean(process.env.DEEPSEEK_API_KEY),model:modelConfig().model,provider:'DeepSeek',dataSource:'AKShare',mode:'after-close'}));
researchRouter.get('/stats',async(req,res)=>{const {rows}=await pool.query("SELECT (SELECT count(*)::int FROM app_conversations WHERE owner_id=$1) AS conversations,count(*) FILTER(WHERE kind='analysis')::int AS analysis,count(*) FILTER(WHERE kind='backtest')::int AS backtests FROM agent_tasks WHERE owner_id=$1 AND deleted_at IS NULL",[req.user.id]);res.json(rows[0]);});
const conversationView=c=>c?{id:c.id,title:c.title,context:c.context,createdAt:c.created_at,updatedAt:c.updated_at}:null;
researchRouter.get('/conversations',async(req,res)=>res.json({conversations:(await pool.query('SELECT * FROM app_conversations WHERE owner_id=$1 ORDER BY updated_at DESC LIMIT 100',[req.user.id])).rows.map(conversationView)}));
researchRouter.get('/conversations/:id',async(req,res)=>{uuid.parse(req.params.id);const c=(await pool.query('SELECT * FROM app_conversations WHERE id=$1',[req.params.id])).rows[0];assert(!c||c.owner_id===req.user.id,'会话不存在',404);res.json({conversation:conversationView(c),jobs:(await pool.query("SELECT * FROM agent_tasks WHERE owner_id=$1 AND input->>'conversationId'=$2 ORDER BY created_at,id",[req.user.id,req.params.id])).rows.map(jobView)});});
researchRouter.get('/jobs',async(req,res)=>{assert(['analysis','backtest','index'].includes(req.query.kind),'任务类型无效');res.json({jobs:(await pool.query('SELECT * FROM agent_tasks WHERE owner_id=$1 AND kind=$2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 50',[req.user.id,req.query.kind])).rows.map(jobView)});});
researchRouter.use('/jobs/:id',async(req,_res,next)=>{uuid.parse(req.params.id);req.task=await store.get(req.params.id,req.user.id);assert(req.task,'任务不存在',404);next();});
researchRouter.get('/jobs/:id',async(req,res)=>res.json(jobView(req.task)));
// The parent /jobs/:id middleware has already checked ownership and deletion.
researchRouter.route('/jobs/:id/rating')
  .all((req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    assert(req.task.kind==='analysis'&&req.task.status==='completed','只能评价已完成的研究回答',409);
    next();
  })
  .get(async(req,res)=>{
    const {rows}=await pool.query('SELECT useful,tools_ok AS "toolsOk" FROM answer_ratings WHERE task_id=$1 AND owner_id=$2',[req.task.id,req.user.id]);
    res.json({rating:rows[0]??null});
  })
  .put(async(req,res)=>{
    const {useful,toolsOk=null}=req.body??{};
    assert(typeof useful==='boolean' && (toolsOk===null||typeof toolsOk==='boolean') &&
      Object.keys(req.body).every(k=>['useful','toolsOk'].includes(k)),'无效评价');
    const calls=req.task.result?.toolCalls;
    assert(toolsOk===null||(Array.isArray(calls)&&calls.length>0),'本次没有工具调用');
    const {rows}=await pool.query(`INSERT INTO answer_ratings(task_id,owner_id,useful,tools_ok) VALUES($1,$2,$3,$4)
      ON CONFLICT(task_id) DO UPDATE SET useful=excluded.useful,tools_ok=excluded.tools_ok,updated_at=now()
      WHERE answer_ratings.owner_id=excluded.owner_id RETURNING useful,tools_ok AS "toolsOk"`,
      [req.task.id,req.user.id,useful,toolsOk]);
    assert(rows.length,'回答不存在',404);
    res.json({rating:rows[0]});
  })
  .delete(async(req,res)=>{
    await pool.query('DELETE FROM answer_ratings WHERE task_id=$1 AND owner_id=$2',[req.task.id,req.user.id]);
    res.json({rating:null});
  });
researchRouter.post('/jobs/:id/delete',async(req,res)=>{await store.deleteBacktest(req.task.id,req.user.id);res.json({ok:true});});
researchRouter.get('/jobs/:id/market-data',async(req,res)=>res.json(await marketDataForJob(req.task)));
researchRouter.get('/jobs/:id/debug',async(req,res)=>{
  const [attempts,calls,retrieval,outbox,tools]=await Promise.all([pool.query('SELECT * FROM task_attempts WHERE task_id=$1 ORDER BY number',[req.task.id]),pool.query('SELECT * FROM model_calls WHERE task_id=$1 ORDER BY started_at',[req.task.id]),pool.query('SELECT * FROM retrieval_runs WHERE task_id=$1 ORDER BY created_at',[req.task.id]),pool.query('SELECT * FROM task_outbox WHERE task_id=$1 ORDER BY created_at',[req.task.id]),pool.query('SELECT * FROM tool_runs WHERE task_id=$1 ORDER BY started_at',[req.task.id])]);
  res.json({task:jobView(req.task),attempts:attempts.rows,calls:calls.rows,retrieval:retrieval.rows,outbox:outbox.rows,tools:tools.rows});
});
researchRouter.post('/jobs/:id/cancel',async(req,res)=>{await store.cancel(req.task.id,req.user.id);res.json({ok:true});});
researchRouter.post('/jobs/:id/retry',async(req,res)=>{
  const old=req.task;assert(['failed','cancelled','needs_review'].includes(old.status),'该任务不可重试',409);
  if(old.status==='needs_review')assert(req.body?.acknowledgeCost===true,'上次模型调用可能已计费，请确认后重试',409);
  if(old.kind==='index'){
    const v=(await pool.query('SELECT v.*,b.title FROM knowledge_versions v JOIN knowledge_bases b ON b.id=v.base_id WHERE v.id=$1 AND b.owner_id=$2',[old.input.versionId,req.user.id])).rows[0];assert(v,'规则版本不存在',404);
    return res.status(202).json((await store.saveKnowledge(req.user.id,{baseId:v.base_id,title:v.title,content:v.content,constraints:v.constraints,fileRef:v.file_ref})).task);
  }
  const fresh=await store.submit(req.user.id,old.kind,old.input.request||old.input,randomUUID());res.status(202).json(jobView(fresh));
});
researchRouter.get('/jobs/:id/events',async(req,res)=>{
  let cursor=req.get('Last-Event-ID')||'0-0';if(!/^\d+-\d+$/.test(cursor))cursor='0-0';
  res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();let closed=false,busy=false,unavailableSent=false;
  req.on('close',()=>{closed=true;clearInterval(timer);});
  const send=async()=>{
    if(closed||busy)return;busy=true;
    try{
      if(!await sessionUser(req)){res.end();closed=true;return;}
      const current=await store.get(req.task.id,req.user.id);
      if(!current){res.end();closed=true;return;}
      try{
        const client=await cache();const first=await client.xRange('events:'+current.id,'-','+',{COUNT:1});
        const older=(a,b)=>{const [x,y]=a.split('-').map(BigInt),[u,v]=b.split('-').map(BigInt);return x<u||(x===u&&y<v);};
        if(cursor!=='0-0'&&(!first.length||older(cursor,first[0].id))){res.write(`data: ${JSON.stringify({type:'snapshot',payload:{job:jobView(current)}})}\n\n`);cursor='0-0';}
        const entries=await client.xRange('events:'+current.id,'('+cursor,'+',{COUNT:2000});
        for(const entry of entries){if(!res.write(`id: ${entry.id}\ndata: ${entry.message.data}\n\n`)){res.end();closed=true;return;}cursor=entry.id;}
        unavailableSent=false;
      }catch{if(!unavailableSent){res.write(`data: ${JSON.stringify({type:'snapshot',payload:{job:jobView(current),message:'流式服务暂不可用，任务状态仍可查询'}})}\n\n`);unavailableSent=true;}}
      if(terminal(current.status)){res.write(`data: ${JSON.stringify({type:current.status,payload:{job:jobView(current)}})}\n\n`);res.end();closed=true;}
      else res.write(': heartbeat\n\n');
    }catch{res.end();closed=true;}finally{busy=false;if(closed)clearInterval(timer);}
  };
  const timer=setInterval(()=>void send(),1000);void send();
});
async function universe(){try{const dir=path.join(dataDir,'research-cache');const files=(await readdir(dir)).filter(x=>/^universe-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort();return files.length?JSON.parse(await readFile(path.join(dir,files.at(-1)),'utf8')):[];}catch{return [];}}
async function submitChat(req,res){
  const body=chatSchema.parse(req.body),conversation=(await pool.query('SELECT * FROM app_conversations WHERE id=$1',[body.conversationId])).rows[0];assert(!conversation||conversation.owner_id===req.user.id,'会话不存在',404);
  const saved=conversation?.context||{};const resolution=resolveStock(body.question,body.symbol||saved.symbol,await universe());
  const input={...body,modelProvider:body.modelProvider||saved.modelProvider||'deepseek',asOf:body.asOf||saved.asOf||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),capital:body.capital??saved.capital??100000,riskPct:body.riskPct??saved.riskPct??0.5,baseId:null,autoRules:true,...resolution,agentTools:true,clarification:null};
  const key=req.get('Idempotency-Key');assert(!key||key.length<=100,'幂等键过长');const task=await store.submit(req.user.id,'analysis',input,key,req.traceId);res.status(202).json(jobView(task));
}
researchRouter.post('/chat',submitChat);researchRouter.post('/analysis',submitChat);
researchRouter.post('/backtests',async(req,res)=>{const key=req.get('Idempotency-Key');assert(!key||key.length<=100,'幂等键过长');res.status(202).json(jobView(await store.submit(req.user.id,'backtest',backtestSchema.parse(req.body),key,req.traceId)));});
knowledgeRouter.get('/',async(req,res)=>res.json({bases:(await pool.query(`SELECT b.*,v.number AS active_number,l.number AS latest_number,l.status AS latest_status,l.error AS latest_error,(SELECT count(*)::int FROM knowledge_chunks c WHERE c.version_id=b.active_version) AS chunks FROM knowledge_bases b LEFT JOIN knowledge_versions v ON v.id=b.active_version LEFT JOIN knowledge_versions l ON l.id=b.latest_version WHERE b.owner_id=$1 AND b.deleted_at IS NULL ORDER BY b.created_at DESC`,[req.user.id])).rows}));
knowledgeRouter.get('/:id',async(req,res)=>{uuid.parse(req.params.id);const base=(await pool.query('SELECT * FROM knowledge_bases WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[req.params.id,req.user.id])).rows[0];assert(base,'知识库不存在',404);res.json({base,versions:(await pool.query('SELECT * FROM knowledge_versions WHERE base_id=$1 ORDER BY number DESC',[base.id])).rows});});
knowledgeRouter.post('/:id/state',async(req,res)=>{
  uuid.parse(req.params.id);assert(typeof req.body?.enabled==='boolean','enabled 必须是布尔值');
  res.json(await store.changeKnowledge(req.user.id,req.params.id,{enabled:req.body.enabled}));
});
knowledgeRouter.post('/:id/delete',async(req,res)=>{
  uuid.parse(req.params.id);res.json(await store.changeKnowledge(req.user.id,req.params.id,{remove:true}));
});
knowledgeRouter.post('/',async(req,res)=>{
  const body=knowledgeSchema.parse(req.body);let fileRef=null;
  if(body.baseId)assert((await pool.query('SELECT 1 FROM knowledge_bases WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[body.baseId,req.user.id])).rowCount,'知识库不存在',404);
  if(body.filename){const relative=path.join('documents',req.user.id,randomUUID()+path.extname(body.filename).toLowerCase());const absolute=path.join(dataDir,relative);await mkdir(path.dirname(absolute),{recursive:true});await writeFile(absolute,body.content,{encoding:'utf8',flag:'wx'});fileRef=relative;}
  res.status(202).json(await store.saveKnowledge(req.user.id,{...body,fileRef},req.traceId));
});
