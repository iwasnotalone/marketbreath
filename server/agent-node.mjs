import {AIMessage} from '@langchain/core/messages';
import {ToolNode} from '@langchain/langgraph/prebuilt';
import {createResearchTools,runResearchTool} from './agent-tools.mjs';

export function createToolExecutor(task,signal,progress,options={}){
  const tools=createResearchTools((name,args)=>{
    signal.throwIfAborted();
    return runResearchTool(task,name,args,signal,progress,options);
  });
  const node=new ToolNode(tools,{handleToolErrors:false});
  return async (callId,name,validatedArgs)=>{
    signal.throwIfAborted();
    // ToolNode parallelizes batches. The caller sequences calls and owns the budget.
    const call={id:callId||'research',name,args:validatedArgs,type:'tool_call'};
    const [message]=await node.invoke([new AIMessage({content:'',tool_calls:[call]})],{signal});
    signal.throwIfAborted();
    // Keep the raw result for caching. The provider adapter formats model content.
    return message.artifact;
  };
}
