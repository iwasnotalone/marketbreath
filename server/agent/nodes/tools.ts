import {AIMessage} from '@langchain/core/messages';
import {ToolNode} from '@langchain/langgraph/prebuilt';
import {createResearchTools,runResearchTool} from '../tools/research.ts';
import type {ResearchTask,Progress,ToolOptions} from '../tools/research.ts';

export function createToolExecutor(task:ResearchTask,signal:AbortSignal,progress:Progress,options:ToolOptions={}){
  const tools=createResearchTools((name,args)=>{
    signal.throwIfAborted();
    return runResearchTool(task,name,args,signal,progress,options);
  });
  const node=new ToolNode(tools,{handleToolErrors:false});
  return async (callId:string,name:string,validatedArgs:Record<string,unknown>):Promise<unknown>=>{
    signal.throwIfAborted();
    // ToolNode parallelizes batches. The caller sequences calls and owns the budget.
    const call={id:callId||'research',name,args:validatedArgs,type:'tool_call' as const};
    const [message]=await node.invoke([new AIMessage({content:'',tool_calls:[call]})],{signal});
    signal.throwIfAborted();
    // Keep the raw result for caching. The provider adapter formats model content.
    return message.artifact;
  };
}
