import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {enabled} from './platform/config.mjs';
import {meteredAnswer} from './platform/billing.mjs';
import {modelConfig} from './chat-models.mjs';
import {aiSpecSchema,aiRunConfigSchema,aiStrategyPrompt} from './ai-strategy-spec.mjs';
import {compileStrategy} from './ai-strategy-compiler.mjs';

import {chatStrategyPrompt} from './strategy-guidance.mjs';

const auth=await import(enabled?'./platform/auth.mjs':'./auth.mjs');
const pg=enabled?(await import('./platform/db.mjs')).pool:null;
const sqlite=enabled?null:auth.authDb;
const ddl=`CREATE TABLE IF NOT EXISTS ai_strategy_versions(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,parent_id TEXT,payload TEXT NOT NULL,created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS ai_strategy_owner ON ai_strategy_versions(owner_id,created_at)`;
if(pg)await pg.query(ddl);else sqlite.exec(ddl);
async function rows(sql,args=[]){let i=0;return pg?(await pg.query(sql.replace(/\?/g,()=>`$${++i}`),args)).rows:sqlite.prepare(sql).all(...args);}
const view=r=>r?{...JSON.parse(r.payload),id:r.id,parentId:r.parent_id,createdAt:r.created_at}:null;
export async function getAiVersion(id,owner){return view((await rows('SELECT * FROM ai_strategy_versions WHERE id=? AND owner_id=?',[id,owner]))[0]);}
const router=Router();router.use(auth.requireAuth,auth.protectWrite);
router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
const busy=new Set();
router.post('/preview',(req,res)=>{const spec=aiSpecSchema.parse(req.body);res.json({spec,...(!spec.unresolved.length?compileStrategy(spec):{})});});
router.get('/',async(req,res)=>res.json({versions:(await rows('SELECT * FROM ai_strategy_versions WHERE owner_id=? ORDER BY created_at DESC LIMIT 100',[req.user.id])).map(view)}));
router.post('/draft',async(req,res)=>{
  const {chat,...body}=z.object({chat:z.boolean().optional(),description:z.string().trim().min(req.body?.chat===true?1:5).max(6000),modelProvider:z.enum(['deepseek','chatgpt']),previousSpec:aiSpecSchema.optional()}).strict().parse(req.body);
  if(busy.has(req.user.id))return res.status(409).json({error:'策略正在生成，请稍候'});
  busy.add(req.user.id);const controller=new AbortController();
  const close=()=>{if(!res.writableEnded)controller.abort();};res.on('close',close);
  try{
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]);
    const generate=async()=>{
      const response=await meteredAnswer(req.user.id,'strategy',body.modelProvider,[
        {role:'system',content:chat?chatStrategyPrompt:aiStrategyPrompt},
        {role:'user',content:JSON.stringify(body)},
      ],signal,async()=>{});
      return response.value;
    };
    if(chat){
      const {runStrategyDraft}=await import('./strategy-graph.mjs');
      const {draft,trace}=await runStrategyDraft({body,generate,signal});
      if('guidance' in draft)return res.json(draft);
      return res.json({...draft,model:modelConfig(body.modelProvider).model,workflow:trace});
    }
    const value=await generate();
    let spec;
    try{spec=aiSpecSchema.parse(JSON.parse(value.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'')));}
    catch(error){const detail=error instanceof z.ZodError?'：'+error.issues.slice(0,4).map(x=>`${x.path.join('.')||'spec'} ${x.message}`).join('；'):'';throw Object.assign(new Error('模型返回的规则格式无效，请重试；未保存或运行任何代码'+detail),{status:502});}
    res.json({spec,model:modelConfig(body.modelProvider).model,...(!spec.unresolved.length?compileStrategy(spec):{})});
  }finally{busy.delete(req.user.id);res.off('close',close);}
});
router.post('/versions',async(req,res)=>{
  const body=z.object({spec:aiSpecSchema,description:z.string().max(6000),parentId:z.string().uuid().nullable().optional(),modelProvider:z.enum(['deepseek','chatgpt'])}).strict().parse(req.body);
  if(body.parentId&&!await getAiVersion(body.parentId,req.user.id))return res.status(404).json({error:'原策略版本不存在'});
  const compiled=compileStrategy(body.spec),id=randomUUID(),createdAt=new Date().toISOString();
  const payload={...compiled,description:body.description,modelProvider:body.modelProvider,model:modelConfig(body.modelProvider).model};
  await rows('INSERT INTO ai_strategy_versions(id,owner_id,parent_id,payload,created_at) VALUES(?,?,?,?,?) RETURNING id',[id,req.user.id,body.parentId||null,JSON.stringify(payload),createdAt]);
  res.status(201).json({...payload,id,parentId:body.parentId||null,createdAt});
});
router.get('/versions/:id/script',async(req,res)=>{
  const version=await getAiVersion(z.string().uuid().parse(req.params.id),req.user.id);
  if(!version)return res.status(404).json({error:'策略版本不存在'});
  res.set('Content-Disposition',`attachment; filename="strategy-${version.id}.py"`).type('text/x-python').send(version.code);
});
router.get('/versions/:id',async(req,res)=>{const version=await getAiVersion(z.string().uuid().parse(req.params.id),req.user.id);if(!version)return res.status(404).json({error:'策略版本不存在'});res.json(version);});
router.get('/runs/:id/bundle',async(req,res)=>{
  const id=z.string().uuid().parse(req.params.id);let job;
  if(pg){const raw=(await pg.query('SELECT result FROM agent_tasks WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[id,req.user.id])).rows[0];job=raw;}
  else{const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(path.join(process.env.DATA_DIR||path.resolve('data'),'research.sqlite'),{readOnly:true});try{const raw=db.prepare('SELECT result FROM jobs WHERE id=? AND owner_id=?').get(id,req.user.id);if(raw?.result)job={result:JSON.parse(raw.result)};}finally{db.close();}}
  const artifact=job?.result?.artifactId;
  if(!z.string().uuid().safeParse(artifact).success)return res.status(404).json({error:'回测文件不存在'});
  const file=path.join(process.env.DATA_DIR||path.resolve('data'),'ai-runs',artifact,'backtest.zip');
  try{const content=await readFile(file);res.set('Content-Disposition',`attachment; filename="backtest-${id}.zip"`).type('application/zip').send(content);}
  catch(error){if(error.code==='ENOENT')return res.status(404).json({error:'回测文件已移除'});throw error;}
});
router.use((error,_req,res,_next)=>res.status(error instanceof z.ZodError?400:error.status||500).json({error:error instanceof z.ZodError?error.issues.map(x=>x.message).join('；'):error.message}));

export const aiBacktest=[auth.requireAuth,auth.protectWrite,async(req,res,next)=>{
  if(req.body?.strategyType!=='ai')return next();
  try{
    const {aiVersionId,...rest}=req.body;z.string().uuid().parse(aiVersionId);
    const version=await getAiVersion(aiVersionId,req.user.id);
    if(!version)return res.status(404).json({error:'策略版本不存在'});
    const {strategyType,...options}=rest;
    const config=aiRunConfigSchema.parse(options),compiled=compileStrategy(version.spec);
    if(compiled.codeHash!==version.codeHash)return res.status(409).json({error:'策略编译器已升级，请重新保存一个版本再回测'});
    req.body={...config,strategyType,aiVersionId,symbol:compiled.spec.symbol,spec:compiled.spec,codeHash:compiled.codeHash,compilerVersion:compiled.compilerVersion};next();
  }catch(error){res.status(error.status||400).json({error:error instanceof z.ZodError?error.issues.map(x=>x.message).join('；'):error.message});}
}];
export default router;