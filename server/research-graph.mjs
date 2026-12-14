import {Annotation,END,START,StateGraph} from '@langchain/langgraph';

const ResearchState=Annotation.Root({
  history:Annotation(),
  round:Annotation(),
  count:Annotation(),
  records:Annotation(),
  calls:Annotation(),
  narrative:Annotation(),
  resume:Annotation(),
});

export async function runGraph(initial,{model,tools,maxRounds}){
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
