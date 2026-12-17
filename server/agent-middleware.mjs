import {toolDefinitions,runResearchTool,validateTool} from './agent-tools.mjs';
import {toolOutput} from './agent-model.mjs';
import {checkConstraints} from './platform/text.mjs';

export const MAX_ROUNDS=7, MAX_CALLS=8;
export function availableTools({round,count}){
  return round<MAX_ROUNDS-1 && count<MAX_CALLS ? toolDefinitions : [];
}

// One policy per task. Run calls sequentially so cache, budget and audit order agree.
export function createToolMiddleware(task,signal,engine,{compute,constraints={},progress=async()=>{},record=async()=>{}}){
  const cache=new Map();
  let executor;
  async function execute(id,name,args){
    if(engine==='legacy')return runResearchTool(task,name,args,signal,progress,{compute,constraints});
    executor??=(await import('./agent-node.mjs')).createToolExecutor(task,signal,progress,{compute,constraints});
    return executor(id,name,args);
  }
  return async function processCalls(state){
    let {count}=state;
    const history=[...state.history], records=[...state.records];
    for(const call of state.calls){
      signal.throwIfAborted();const entry={callId:call.id,name:call.name,status:'started',startedAt:new Date().toISOString()};
      await record(entry);let result;
      try{
        if(count>=MAX_CALLS)throw Error('已达到本轮工具次数上限，请依据已有结果回答');
        count++;
        const args=validateTool(call.name,JSON.parse(call.arguments));entry.arguments=args;
        await progress('正在调用研究工具：'+call.name);
        const key=call.name+JSON.stringify(args);
        if(cache.has(key)){result=cache.get(key);entry.cached=true;}
        else{
          result=await execute(call.id,call.name,args);
          if(call.name==='analyze_stock'){
            const checks=checkConstraints(constraints,result,task.input);result={...result,constraintChecks:checks};
            if(checks.some(c=>c.status!=='passed'))result.plan={...result.plan,shares:0,trigger:'强制规则未全部通过，暂不提供可执行仓位。'};
          }
          cache.set(key,result);
        }
        entry.status='completed';entry.result=result;
      }catch(error){entry.status=signal.aborted?'cancelled':'failed';entry.error=String(error.message).slice(0,1200);result={error:entry.error};}
      entry.finishedAt=new Date().toISOString();await record(entry);records.push(entry);signal.throwIfAborted();
      history.push(toolOutput(task.input.modelProvider,call.id,result));
    }
    return {history,records,count};
  };
}
