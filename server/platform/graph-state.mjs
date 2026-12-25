import {createHash} from 'node:crypto';
import {MAX_ROUNDS,MAX_CALLS} from '../agent/state/limits.ts';
import {transaction} from './db.mjs';

// Self-managed explicit snapshots, not an official LangGraph saver.
export const GRAPH_STATE_VERSION='research-graph-v1';
const uncertain=message=>Object.assign(Error(message),{uncertain:true});
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;

function cleanMessage(item){
  if(!item||typeof item!=='object')throw uncertain('检查点消息格式无效');
  if(item.type==='function_call')return {type:item.type,call_id:String(item.call_id),name:String(item.name),arguments:String(item.arguments)};
  if(item.type==='function_call_output')return {type:item.type,call_id:String(item.call_id),output:String(item.output)};
  if(!['user','assistant','tool','system'].includes(item.role))throw uncertain('检查点消息角色无效');
  const out={role:item.role,content:typeof item.content==='string'?item.content:null};
  if(Array.isArray(item.tool_calls))out.tool_calls=item.tool_calls.map(call=>({id:String(call.id),type:'function',function:{name:String(call.function.name),arguments:String(call.function.arguments)}}));
  if(item.role==='tool')out.tool_call_id=String(item.tool_call_id);
  return out;
}
function cleanState(input){
  if(!input||typeof input!=='object'||!Array.isArray(input.history)||!Array.isArray(input.records)||!Array.isArray(input.calls))throw uncertain('检查点状态格式无效');
  const {round,count}=input;
  if(!Number.isInteger(round)||round<0||round>MAX_ROUNDS||!Number.isInteger(count)||count<0||count>MAX_CALLS)throw uncertain('检查点调用预算无效');
  const state={history:input.history.map(cleanMessage),round,count,
    records:input.records.map(r=>{if(!r||typeof r!=='object'||typeof r.callId!=='string')throw uncertain('检查点工具记录无效');return JSON.parse(JSON.stringify(r));}),
    calls:input.calls.map(c=>{if(!c||typeof c.id!=='string'||typeof c.name!=='string'||typeof c.arguments!=='string')throw uncertain('检查点调用格式无效');return {id:c.id,name:c.name,arguments:c.arguments};}),
    narrative:typeof input.narrative==='string'?input.narrative:''};
  if(Buffer.byteLength(JSON.stringify(state))>5_000_000)throw uncertain('检查点状态超过大小限制');
  return state;
}

export function createGraphCheckpoint(db,task,{messages,model}={}){
  const hash=context=>createHash('sha256').update(JSON.stringify(stable({
    version:GRAPH_STATE_VERSION,ownerId:task.owner_id,input:task.input,
    model:{provider:task.input.modelProvider||'deepseek',id:model?.id,model:model?.model},messages:context,budgets:{rounds:MAX_ROUNDS,calls:MAX_CALLS}
  }))).digest('hex');
  let fingerprint=messages?hash(messages):null;
  async function locked(fn){
    return transaction(async c=>{
      const current=(await c.query("SELECT id,owner_id,attempt_id,status,lease_until FROM agent_tasks WHERE id=$1 FOR UPDATE",[task.id])).rows[0];
      if(!current||current.owner_id!==task.owner_id||current.attempt_id!==task.attempt_id||current.status!=='running'||new Date(current.lease_until)<=new Date())throw Object.assign(Error('任务已停止或执行租约失效'),{status:409});
      return fn(c);
    },db);
  }
  async function save(c,state,next,pending){
    const clean=cleanState(state);
    if(!['model','tools','end'].includes(next))throw uncertain('检查点节点无效');
    if(next==='tools'&&!clean.calls.length)throw uncertain('检查点缺少待执行工具');
    const existing=(await c.query('SELECT * FROM research_graph_state WHERE task_id=$1 FOR UPDATE',[task.id])).rows[0];
    if(existing&&(existing.owner_id!==task.owner_id||existing.fingerprint!==fingerprint))throw uncertain('检查点上下文不一致，无法安全恢复');
    const saved={...clean,next};
    if(existing)await c.query('UPDATE research_graph_state SET attempt_id=$2,state=$3,pending=$4,updated_at=now() WHERE task_id=$1',[task.id,task.attempt_id,saved,pending]);
    else await c.query('INSERT INTO research_graph_state(task_id,owner_id,attempt_id,fingerprint,state,pending) VALUES($1,$2,$3,$4,$5,$6)',[task.id,task.owner_id,task.attempt_id,fingerprint,saved,pending]);
  }
  return {
    bind(context){fingerprint=hash(context);},
    async load(){
      if(!fingerprint)throw uncertain('检查点缺少模型上下文');
      return locked(async c=>{
        const row=(await c.query('SELECT * FROM research_graph_state WHERE task_id=$1',[task.id])).rows[0];
        if(!row)return null;
        if(row.owner_id!==task.owner_id||row.fingerprint!==fingerprint)throw uncertain('检查点上下文不一致，无法安全恢复');
        if(row.attempt_id===task.attempt_id)throw uncertain('检查点只能由获得租约的新尝试恢复');
        if(row.pending)throw uncertain('模型调用可能已计费，不能自动重试');
        const state=cleanState(row.state);
        const {next}=row.state;
        const valid=(next==='tools'&&state.calls.length)||(next==='model'&&!state.calls.length)||(next==='end'&&!state.calls.length);
        if(!valid)throw uncertain('检查点节点状态无效');
        return {state,next,pending:false};
      });
    },
    modelStart(state){return locked(c=>save(c,state,'model',true));},
    modelRejected(state){return locked(c=>save(c,state,'model',false));},
    nodeDone(state,next){return locked(c=>save(c,state,next,false));}
  };
}
