import {isDeepStrictEqual} from 'node:util';
import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {compileStrategy} from '../../modules/strategy/ai-strategy-compiler.ts';
import {parseChatDraft} from '../../modules/strategy/strategy-guidance.ts';

type Spec = ReturnType<typeof compileStrategy>['spec'];
type Draft = ReturnType<typeof parseChatDraft> | ReturnType<typeof compileStrategy>;
type DraftRequest = {
  body: {description:string; modelProvider:string; previousSpec?:Spec};
  generate: () => Promise<string>;
  signal?: AbortSignal;
};

const rules:readonly (keyof Spec)[]=['symbol','assetType','exchange','entry','exit','positionPct','stopLossPct','takeProfitPct','maxHoldingBars','timing','riskTiming'];

function summarize(spec:Spec,previous?:Spec){
  return {
    entryConditions:spec.entry.conditions.length,
    exitConditions:spec.exit.conditions.length,
    riskControls:[spec.stopLossPct,spec.takeProfitPct,spec.maxHoldingBars].filter(x=>x!=null).length,
    assumptions:spec.assumptions.length,
    changedRules:previous?rules.filter(key=>!isDeepStrictEqual(previous[key],spec[key])):[],
  };
}

const State=Annotation.Root({
  plan:Annotation<'create'|'revise'>(),
  status:Annotation<'needs_clarification'|'awaiting_confirmation'>(),
  review:Annotation<ReturnType<typeof summarize>|undefined>(),
  steps:Annotation<string[]>({reducer:(prior,next)=>prior.concat(next),default:()=>[]}),
});

// Keep prompts, replies and code local to each invocation, outside graph state.
export async function runStrategyDraft({body,generate,signal}:DraftRequest){
  let raw:string;
  let draft:Draft|undefined;
  let parsedSpec:Spec;
  signal?.throwIfAborted();
  const graph=new StateGraph(State)
    .addNode('planDraft',()=>({plan:body.previousSpec?'revise':'create',steps:['plan']}))
    .addNode('generate',async()=>{
      signal?.throwIfAborted();
      raw=await generate();
      return {steps:['generate']};
    })
    .addNode('parse',()=>{
      draft=parseChatDraft(raw);
      if('spec' in draft)parsedSpec=draft.spec;
      return {steps:['parse']};
    })
    .addNode('clarify',()=>({status:'needs_clarification',steps:['clarify']}))
    .addNode('compile',()=>{
      draft=compileStrategy(parsedSpec);
      return {steps:['validate']};
    })
    .addNode('reviewRules',()=>({review:summarize(parsedSpec,body.previousSpec),steps:['review']}))
    .addNode('confirm',()=>({status:'awaiting_confirmation',steps:['confirm']}))
    .addEdge(START,'planDraft')
    .addEdge('planDraft','generate')
    .addEdge('generate','parse')
    .addConditionalEdges('parse',()=>parsedSpec && !parsedSpec.unresolved.length
      ? ['compile','reviewRules'] : 'clarify',['compile','reviewRules','clarify'])
    .addEdge('clarify',END)
    .addEdge(['compile','reviewRules'],'confirm')
    .addEdge('confirm',END)
    .compile();
  const trace=await graph.invoke({steps:[]},{signal});
  if(!draft)throw new Error('Strategy graph ended without a draft');
  return {draft,trace};
}
