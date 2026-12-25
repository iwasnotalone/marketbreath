import {Annotation,END,START,StateGraph} from '@langchain/langgraph';

export type Message = Record<string, unknown>;
export type ToolCall = {id:string; name:string; arguments:string};
export interface ToolRecord {
  callId:string;
  name:string;
  status:'started'|'completed'|'cancelled'|'failed';
  startedAt:string;
  finishedAt?:string;
  arguments?:unknown;
  cached?:boolean;
  result?:unknown;
  error?:string;
}
export interface State {
  history:Message[];
  round:number;
  count:number;
  records:ToolRecord[];
  calls:ToolCall[];
  narrative?:string;
  resume?:'model'|'tools'|'end';
}
export interface Nodes {
  model:(state:State)=>Promise<State>;
  tools:(state:State)=>Promise<State>;
  maxRounds:number;
}

const ResearchState=Annotation.Root({
  history:Annotation<State['history']>(),
  round:Annotation<State['round']>(),
  count:Annotation<State['count']>(),
  records:Annotation<State['records']>(),
  calls:Annotation<State['calls']>(),
  narrative:Annotation<State['narrative']>(),
  resume:Annotation<State['resume']>(),
});

export async function runGraph(initial:State,{model,tools,maxRounds}:Nodes):Promise<State>{
  const graph=new StateGraph(ResearchState)
    .addNode('model',model)
    .addNode('tools',tools)
    .addConditionalEdges(START,state=>state.resume==='tools'?'tools':state.resume==='end'?END:'model',['model','tools',END])
    .addConditionalEdges('model',state=>state.calls.length ? 'tools' : END,['tools',END])
    .addConditionalEdges('tools',state=>state.round<maxRounds ? 'model' : END,['model',END])
    .compile();

  // Only the nodes observe cancellation: wait for the final record write before rejecting.
  return graph.invoke(initial,{recursionLimit:2*maxRounds+2});
}
