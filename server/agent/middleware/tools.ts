import {toolDefinitions,runResearchTool,validateTool} from '../../agent-tools.mjs';
import {toolOutput} from '../../agent-model.mjs';
import {checkConstraints} from '../../platform/text.mjs';

import {MAX_ROUNDS,MAX_CALLS} from '../state/limits.ts';
export {MAX_ROUNDS,MAX_CALLS};

type Fields = Record<string, unknown>;
type Task = Fields & {input: Fields & {modelProvider?: string; capital?: number}};
type Result = Fields & {plan?: Fields};
type Call = {id: string; name: string; arguments: string};
type Entry = {
  callId: string; name: string; startedAt: string; finishedAt?: string;
  status: 'started' | 'cancelled' | 'failed' | 'completed';
  arguments?: Fields; cached?: boolean; result?: Result; error?: string;
};
type Options = {
  compute?: typeof import('../../platform/python.mjs').calculate;
  constraints?: Fields & {maxPositionPct?: number; requireExit?: boolean; noLossAveraging?: boolean};
  progress?: (message: string) => Promise<void>;
  record?: (entry: Entry) => Promise<void>;
};
type Budget = {round: number; count: number};
type CallState = {count: number; history: Fields[]; records: Entry[]; calls: Call[]};

export function availableTools({round,count}: Budget){
  return round<MAX_ROUNDS-1 && count<MAX_CALLS ? toolDefinitions : [];
}

// One policy per task. Run calls sequentially so cache, budget and audit order agree.
export function createToolMiddleware(task: Task,signal: AbortSignal,engine: 'legacy' | 'langgraph',{compute,constraints={},progress=async()=>{},record=async()=>{}}: Options){
  const cache=new Map<string,{result: Result}>();
  let executor: ((id: string,name: string,args: Fields) => Promise<unknown>) | undefined;
  async function execute(id: string,name: string,args: Fields): Promise<unknown>{
    if(engine==='legacy')return runResearchTool(task,name,args,signal,progress,{compute,constraints});
    executor??=(await import('../../agent-node.mjs')).createToolExecutor(task,signal,progress,{compute,constraints});
    return executor(id,name,args);
  }
  return async function processCalls(state: CallState){
    let {count}=state;
    const history=[...state.history], records=[...state.records];
    for(const call of state.calls){
      signal.throwIfAborted();const entry: Entry={callId:call.id,name:call.name,status:'started',startedAt:new Date().toISOString()};
      await record(entry);let result: Result;
      try{
        if(count>=MAX_CALLS)throw Error('已达到本轮工具次数上限，请依据已有结果回答');
        count++;
        const args: Fields=validateTool(call.name,JSON.parse(call.arguments));entry.arguments=args;
        await progress('正在调用研究工具：'+call.name);
        const key=call.name+JSON.stringify(args);
        const cached=cache.get(key);
        if(cached!==undefined){result=cached.result;entry.cached=true;}
        else{
          const output=await execute(call.id,call.name,args);
          if(!isToolResult(output))throw Error('研究工具返回格式无效');
          result=output;
          if(call.name==='analyze_stock'){
            const checks=checkConstraints(constraints,result,task.input);result={...result,constraintChecks:checks};
            if(checks.some(c=>c.status!=='passed'))result.plan={...result.plan,shares:0,trigger:'强制规则未全部通过，暂不提供可执行仓位。'};
          }
          cache.set(key,{result});
        }
        entry.status='completed';entry.result=result;
      }catch(error){entry.status=signal.aborted?'cancelled':'failed';entry.error=String(typeof error==='object' && error && 'message' in error ? error.message : undefined).slice(0,1200);result={error:entry.error};}
      entry.finishedAt=new Date().toISOString();await record(entry);records.push(entry);signal.throwIfAborted();
      history.push(toolOutput(task.input.modelProvider==='chatgpt'?'chatgpt':'deepseek',call.id,result));
    }
    return {history,records,count};
  };
}

function isToolResult(value: unknown): value is Result {
  return typeof value==='object' && value!==null && !Array.isArray(value) &&
    (!('plan' in value) || value.plan==null || typeof value.plan==='object');
}
