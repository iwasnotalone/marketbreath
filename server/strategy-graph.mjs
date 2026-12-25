import {isDeepStrictEqual} from 'node:util';
import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {compileStrategy} from './ai-strategy-compiler.mjs';
import {parseChatDraft} from './strategy-guidance.mjs';

/** @typedef {ReturnType<typeof compileStrategy>['spec']} Spec */
/** @typedef {ReturnType<typeof parseChatDraft> | ReturnType<typeof compileStrategy>} Draft */

/** @type {ReadonlyArray<keyof Spec>} */
const rules=['symbol','assetType','exchange','entry','exit','positionPct','stopLossPct','takeProfitPct','maxHoldingBars','timing','riskTiming'];

/**
 * @param {Spec} spec
 * @param {Spec} [previous]
 */
function summarize(spec,previous){
  return {
    entryConditions:spec.entry.conditions.length,
    exitConditions:spec.exit.conditions.length,
    riskControls:[spec.stopLossPct,spec.takeProfitPct,spec.maxHoldingBars].filter(x=>x!=null).length,
    assumptions:spec.assumptions.length,
    changedRules:previous?rules.filter(key=>!isDeepStrictEqual(previous[key],spec[key])):[],
  };
}

/** @typedef {{plan:'create'|'revise',steps:string[],status:'needs_clarification'|'awaiting_confirmation',review?:ReturnType<typeof summarize>}} Trace */

/**
 * @param {string[]} prior
 * @param {string[]} next
 */
function appendSteps(prior,next){return prior.concat(next);}

const State=Annotation.Root({
  plan:Annotation(),status:Annotation(),review:Annotation(),
  steps:Annotation({reducer:appendSteps,default:()=>[]}),
});

/**
 * Keep prompts, raw replies and code out of graph state and callbacks.
 * Each invocation owns its payload; only metadata crosses graph edges.
 * @returns {Promise<{draft:Draft,trace:Trace}>}
 * @param {{body:{description:string,modelProvider:string,previousSpec?:Spec},generate:()=>Promise<string>,signal?:AbortSignal}} request
 */
export async function runStrategyDraft({body,generate,signal}){
  /** @type {string} */
  let raw;
  /** @type {Draft|undefined} */
  let draft;
  /** @type {Spec} */
  let parsedSpec;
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
  const trace=/** @type {Trace} */(await graph.invoke({steps:[]},{signal}));
  if(!draft)throw new Error('Strategy graph ended without a draft');
  return {draft,trace};
}
