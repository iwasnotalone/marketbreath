import {billing,billingEnabled} from './billing.mjs';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {pool,transaction} from './db.mjs';
import {assert,retrievalMethod,tokenizerVersion,chunkVersion} from './config.mjs';
import {traceId} from './telemetry.mjs';
export const jobView=r=>r?{id:r.id,ownerId:r.owner_id,kind:r.kind,status:r.status,input:r.input,result:r.result,error:r.error,traceId:r.trace_id,attemptId:r.attempt_id,createdAt:r.created_at,updatedAt:r.updated_at}:null;
export class Store {
  constructor(db=pool) {this.db=db;}
  tx(fn){return transaction(fn,this.db);}
  async task(client,owner,kind,input,key=randomUUID(),requestTrace=traceId()) {
    const id=randomUUID();
    const {rows}=await client.query('INSERT INTO agent_tasks(id,owner_id,kind,input,trace_id,idempotency_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id,idempotency_key) DO NOTHING RETURNING *',[id,owner,kind,input,requestTrace,key]);
    if(!rows.length){const existing=(await client.query('SELECT * FROM agent_tasks WHERE owner_id=$1 AND idempotency_key=$2',[owner,key])).rows[0];assert(existing.kind===kind&&isDeepStrictEqual(existing.input,JSON.parse(JSON.stringify(input))),'幂等键已用于不同的请求',409);return existing;}
    await client.query('INSERT INTO task_outbox(id,task_id) VALUES($1,$2)',[randomUUID(),id]);return rows[0];
  }
  async saveKnowledge(owner,{baseId,title,content,constraints={},fileRef=null},requestTrace) {
    return this.tx(async client=>{
      const id=baseId||randomUUID();
      if(baseId){const base=(await client.query('SELECT * FROM knowledge_bases WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR UPDATE',[id,owner])).rows[0];assert(base,'知识库不存在',404);await client.query('UPDATE knowledge_bases SET title=$2 WHERE id=$1',[id,title]);}
      else await client.query('INSERT INTO knowledge_bases(id,owner_id,title) VALUES($1,$2,$3)',[id,owner,title]);
      const number=Number((await client.query('SELECT coalesce(max(number),0)+1 AS n FROM knowledge_versions WHERE base_id=$1',[id])).rows[0].n);
      const version=randomUUID();
      await client.query('INSERT INTO knowledge_versions(id,base_id,number,content,constraints,file_ref,retrieval_method,tokenizer_version,chunk_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[version,id,number,content,constraints,fileRef,retrievalMethod,tokenizerVersion,chunkVersion]);
      await client.query('UPDATE knowledge_bases SET latest_version=$2 WHERE id=$1',[id,version]);
      const task=await this.task(client,owner,'index',{baseId:id,versionId:version},'index:'+version,requestTrace);
      return {baseId:id,versionId:version,number,task:jobView(task)};
    });
  }
  async changeKnowledge(owner,id,{enabled,remove=false}) {
    return this.tx(async client=>{
      const base=(await client.query('SELECT * FROM knowledge_bases WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR UPDATE',[id,owner])).rows[0];
      assert(base,'规则方案不存在',404);
      if(remove)await client.query('UPDATE knowledge_bases SET enabled=false,deleted_at=now() WHERE id=$1',[id]);
      else await client.query('UPDATE knowledge_bases SET enabled=$2 WHERE id=$1',[id,enabled]);
      if(remove||!enabled)await client.query("UPDATE app_conversations SET context=context || '{\"baseId\":null}'::jsonb WHERE owner_id=$1 AND context->>'baseId'=$2",[owner,id]);
      return {ok:true};
    });
  }
  async submit(owner,kind,input,key,requestTrace) {
    return this.tx(async client=>{
      if(billingEnabled)await client.query('SELECT pg_advisory_xact_lock(72260402)');
      if(key)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[owner+':'+key]);
      if(key){const previous=(await client.query('SELECT * FROM agent_tasks WHERE owner_id=$1 AND idempotency_key=$2',[owner,key])).rows[0];if(previous){assert(previous.kind===kind&&isDeepStrictEqual(previous.input.request,JSON.parse(JSON.stringify(input))),'幂等键已用于不同的请求',409);return previous;}}
      let version=null,versions=[];
      if(kind==='analysis'&&input.autoRules){
        versions=(await client.query("SELECT v.*,b.title FROM knowledge_bases b JOIN knowledge_versions v ON v.id=b.active_version WHERE b.owner_id=$1 AND b.enabled=true AND b.deleted_at IS NULL AND v.status='ready' ORDER BY b.created_at,b.id FOR SHARE OF b",[owner])).rows;
        version=versions[0]||null;
      }else if(input.baseId){
        const base=(await client.query('SELECT * FROM knowledge_bases WHERE id=$1 AND owner_id=$2 FOR SHARE',[input.baseId,owner])).rows[0];
        assert(base,'规则方案不存在',404);
        if(base.enabled&&!base.deleted_at){version=(await client.query("SELECT * FROM knowledge_versions WHERE id=$1 AND status='ready'",[base.active_version])).rows[0];assert(version,'所选规则还没有可用的索引版本',409);}
      }
      const pinned={...input,baseId:version?.base_id||null,request:input,versionId:version?.id||null,
        ...(input.autoRules?{ruleVersions:versions.map(v=>({baseId:v.base_id,versionId:v.id,title:v.title,number:v.number}))}:{})};
      if(kind==='analysis') {
        const c=(await client.query('SELECT * FROM app_conversations WHERE id=$1 FOR UPDATE',[input.conversationId])).rows[0];assert(!c||c.owner_id===owner,'会话不存在',404);
        const saved=await client.query('INSERT INTO app_conversations(id,owner_id,title,context) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET context=excluded.context,updated_at=now() WHERE app_conversations.owner_id=excluded.owner_id RETURNING id',[input.conversationId,owner,input.question.slice(0,60),pinned]);
        assert(saved.rowCount,'会话不存在',404);
      }
      if(billingEnabled&&kind==='backtest'){
        const settings=await billing.settings(client);
        assert(!(await client.query("SELECT 1 FROM agent_tasks WHERE owner_id=$1 AND kind='backtest' AND status IN ('queued','running','cancel_requested') LIMIT 1",[owner])).rowCount,'已有回测正在处理，请完成后再提交',409);
        const count=(await client.query("SELECT count(*)::int AS n FROM agent_tasks WHERE owner_id=$1 AND kind='backtest' AND created_at >= date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'",[owner])).rows[0].n;
        assert(count<settings.backtestsPerDay,'今日回测次数已达上限，请明日再试',429);
      }
      const task=await this.task(client,owner,kind,pinned,key,requestTrace);
      if(billingEnabled&&kind==='analysis')await billing.reserve(client,owner,'analysis',input.modelProvider||'deepseek',task.id);
      return task;
    });
  }
  async get(id,owner) {return (await this.db.query('SELECT * FROM agent_tasks WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL',[id,owner])).rows[0];}
  async deleteBacktest(id,owner) {
    const result=await this.db.query("UPDATE agent_tasks SET deleted_at=now(),updated_at=now(),status=CASE WHEN status='queued' THEN 'cancelled' WHEN status='running' THEN 'cancel_requested' ELSE status END WHERE id=$1 AND owner_id=$2 AND kind='backtest' AND deleted_at IS NULL RETURNING id",[id,owner]);
    assert(result.rowCount,'回测记录不存在',404);
  }
  async claim(id) {
    return this.tx(async client=>{
      const attempt=randomUUID();
      const task=(await client.query("UPDATE agent_tasks SET status='running',attempt_id=$2,attempt_count=attempt_count+1,lease_until=now()+interval '45 seconds',updated_at=now() WHERE id=$1 AND status='queued' RETURNING *",[id,attempt])).rows[0];
      if(!task)return null;
      await client.query("INSERT INTO task_attempts(id,task_id,number,status) VALUES($1,$2,$3,'running')",[attempt,id,task.attempt_count]);return task;
    });
  }
  async heartbeat(task) {return (await this.db.query("UPDATE agent_tasks SET lease_until=now()+interval '45 seconds' WHERE id=$1 AND attempt_id=$2 AND status IN ('running','cancel_requested') RETURNING status",[task.id,task.attempt_id])).rows[0]?.status;}
  async finish(task,result,write) {
    return this.tx(async client=>{
      const current=(await client.query('SELECT * FROM agent_tasks WHERE id=$1 FOR UPDATE',[task.id])).rows[0];
      assert(current.attempt_id===task.attempt_id && current.status==='running','任务已停止或被其他执行接管',409);
      if(write)await write(client);
      await client.query("UPDATE agent_tasks SET status='completed',result=$2,error=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[task.id,result]);
      await client.query("UPDATE task_attempts SET status='completed',finished_at=now() WHERE id=$1",[task.attempt_id]);
    });
  }
  async fail(task,error,{expiredOnly=false}={}) {
    return this.tx(async client=>{
      const current=(await client.query('SELECT * FROM agent_tasks WHERE id=$1 FOR UPDATE',[task.id])).rows[0];
      if(current.attempt_id!==task.attempt_id||!['running','cancel_requested'].includes(current.status))return current.status;
      if(expiredOnly&&new Date(current.lease_until)>new Date())return current.status;
      const uncertain=error.uncertain===true||(await client.query("SELECT 1 FROM model_calls WHERE attempt_id=$1 AND status IN ('started','unknown') LIMIT 1",[task.attempt_id])).rowCount>0||(await client.query('SELECT 1 FROM research_graph_state WHERE task_id=$1 AND pending=true LIMIT 1',[task.id])).rowCount>0;
      const cancelled=current.status==='cancel_requested';
      const retry=!cancelled&&!uncertain&&error.retryable&&current.attempt_count<3;
      const status=cancelled?'cancelled':uncertain?'needs_review':retry?'queued':'failed';
      const message=cancelled?'用户已取消任务':uncertain?'模型调用结果未确认，请查看执行记录后决定是否重新提交':String(error.message).slice(0,500);
      await client.query('UPDATE agent_tasks SET status=$2,error=$3,lease_until=NULL,updated_at=now() WHERE id=$1',[task.id,status,message]);
      await client.query('UPDATE task_attempts SET status=$2,error=$3,finished_at=now() WHERE id=$1',[task.attempt_id,status==='queued'?'retrying':status,message]);
      await client.query("UPDATE model_calls SET status='unknown',finished_at=now() WHERE attempt_id=$1 AND status='started'",[task.attempt_id]);
      if(retry)await client.query("INSERT INTO task_outbox(id,task_id,available_at) VALUES($1,$2,now()+($3*interval '1 second'))",[randomUUID(),task.id,5*2**(current.attempt_count-1)]);
      if(task.kind==='index'&&!retry)await client.query('UPDATE knowledge_versions SET status=$2,error=$3 WHERE id=$1 AND status<>\'ready\'',[task.input.versionId,cancelled?'cancelled':'failed',message]);
      return status;
    });
  }
  async recover() {
    // Row locks serialize recovery with completion. Any in-flight model call requires review.
    const {rows}=await this.db.query("SELECT * FROM agent_tasks WHERE status IN ('running','cancel_requested') AND lease_until<now()");
    for(const task of rows)await this.fail(task,Object.assign(Error('Worker 租约过期'),{retryable:true}),{expiredOnly:true});
    // A cancelled queued index must not remain permanently pending.
    await this.db.query("UPDATE knowledge_versions SET status='cancelled' WHERE status IN ('pending','indexing') AND id IN (SELECT (input->>'versionId')::uuid FROM agent_tasks WHERE kind='index' AND status='cancelled')");
  }
  async cancel(id,owner) {return (await this.db.query("UPDATE agent_tasks SET status=CASE WHEN status='queued' THEN 'cancelled' ELSE 'cancel_requested' END,updated_at=now() WHERE id=$1 AND owner_id=$2 AND status IN ('queued','running') RETURNING *",[id,owner])).rows[0];}
}
export const store=new Store();
