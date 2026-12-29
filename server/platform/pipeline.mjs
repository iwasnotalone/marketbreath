import {remember} from '../modules/research/recall.service.ts';
import {ResearchContextService} from '../modules/research/context.service.ts';
import {ResearchContextRepository} from '../modules/research/context.repository.ts';
export {__setEmbeddingExtractor} from '../modules/research/context.service.ts';
import {createGraphCheckpoint} from './graph-state.mjs';
import {randomUUID} from 'node:crypto';
import {pool} from './db.mjs';
import {store} from './store.mjs';
import {Models} from './models.mjs';
import {emit} from './redis.mjs';
import {chunks,tokens} from './text.mjs';
import {assert,tokenizerVersion,chunkVersion} from './config.mjs';
import {calculate} from './python.mjs';
import {span} from './telemetry.mjs';
import {runAgent} from '../agent/research-agent.ts';
import {modelConfig} from '../modules/research/chat-models.ts';

function contextFor(db){return new ResearchContextService(new ResearchContextRepository(db));}
export async function retrieve(task,version,models,signal,db=pool,options={}) {
  return contextFor(db).retrieve(task,version,models,signal,options);
}
export async function execute(task,signal,{db=pool,taskStore=store,models=new Models(),send=emit,compute=calculate}={}) {
  const progress=message=>send(task,'progress',{message});
  await send(task,'attempt_started',{message:'任务已开始'});
  if(task.kind==='index') {
    const version=(await db.query('SELECT v.* FROM knowledge_versions v JOIN knowledge_bases b ON b.id=v.base_id WHERE v.id=$1 AND b.owner_id=$2',[task.input.versionId,task.owner_id])).rows[0];assert(version,'规则版本不存在',404);
    assert(version.tokenizer_version===tokenizerVersion&&version.chunk_version===chunkVersion,'索引分词或切分配置已变更，请新建版本',409);
    await db.query("UPDATE knowledge_versions SET status='indexing',error=NULL WHERE id=$1",[version.id]);
    const pieces=chunks(version.content);assert(pieces.length,'文件中没有可索引文字');
    await progress(`正在为 ${pieces.length} 个片段建立中文关键词索引`);
    signal.throwIfAborted();
    await taskStore.finish(task,{versionId:version.id,chunks:pieces.length,method:'keyword'},async client=>{
      // Lock the base first: concurrent version completion cannot move the pointer backwards.
      await client.query('SELECT id FROM knowledge_bases WHERE id=$1 FOR UPDATE',[version.base_id]);
      await client.query('DELETE FROM knowledge_chunks WHERE version_id=$1',[version.id]);
      for(let i=0;i<pieces.length;i++){signal.throwIfAborted();await client.query("INSERT INTO knowledge_chunks(id,version_id,ordinal,content,search) VALUES($1,$2,$3,$4,to_tsvector('simple',$5))",[randomUUID(),version.id,i,pieces[i],tokens(pieces[i]).join(' ')]);}
      await client.query("UPDATE knowledge_versions SET status='ready',error=NULL WHERE id=$1",[version.id]);
      await client.query('UPDATE knowledge_bases SET active_version=$2 WHERE id=$1 AND (active_version IS NULL OR (SELECT number FROM knowledge_versions WHERE id=active_version)<$3)',[version.base_id,version.id,version.number]);
    });return;
  }
  if(task.input.clarification&&!task.input.agentTools){await taskStore.finish(task,{type:'message',aiMode:'rules',narrative:task.input.clarification});return;}
  const chatting=task.kind==='analysis'&&(task.input.agentTools||task.input.mode==='chat');
  if(chatting)await progress('正在结合对话思考回复');
  const facts=chatting?{type:'message'}:await span('python.calculate',task,()=>compute(task,signal,progress));
  if(task.kind==='backtest'){signal.throwIfAborted();await taskStore.finish(task,facts);return;}
  const {messages,applied,version,evidence,constraintChecks,constraints,originalPlan,references}=
    await contextFor(db).build(task,facts,chatting,models,signal,progress,result=>send(task,'analysis',{result}));
  let agentResult;
  const narrative=task.input.agentTools?(agentResult=await runAgent(task,messages,signal,{models,compute,constraints,progress,checkpoint:typeof db.connect==='function'?createGraphCheckpoint(db,task,{messages,model:modelConfig(task.input.modelProvider)}):null,record:entry=>db.query('INSERT INTO tool_runs(task_id,attempt_id,call_id,detail) VALUES($1,$2,$3,$4) ON CONFLICT(task_id,attempt_id,call_id) DO UPDATE SET detail=EXCLUDED.detail',[task.id,task.attempt_id,entry.callId,entry])})).narrative:await models.answer(task,messages,signal,text=>send(task,'token',{text}));
  if(agentResult)await send(task,'token',{text:narrative});
  const analyses=agentResult?.toolCalls.filter(t=>t.name==='analyze_stock'&&t.status==='completed'&&!t.cached)||[];
  const finalFacts=analyses.length===1?analyses[0].result:facts;
  const labels=new Set(references.map(r=>r.label));
  assert([...narrative.matchAll(/\[(R\d+)\]/g)].every(m=>labels.has(m[1])),'模型返回了不存在的证据引用',502);
  signal.throwIfAborted();
  const config=modelConfig(task.input.modelProvider);
  await taskStore.finish(task,{...finalFacts,...(agentResult?{toolCalls:agentResult.toolCalls}:{}),narrative,aiMode:config.id,model:config.model,references,ruleVersion:version?{id:version.id,number:version.number}:null,ruleVersions:applied.map(a=>({id:a.version.id,baseId:a.version.base_id,number:a.version.number,title:a.title})),constraintChecks:finalFacts.constraintChecks??constraintChecks,originalPlan,evidenceDegraded:evidence?.degraded||null,retrievalMethod:version?(evidence.method??'keyword'):null,evidenceNotice:evidence?.noMatch?'未匹配到相关规则片段，本次回答只依据行情与结构化约束。':null},client=>remember(client,task));
}