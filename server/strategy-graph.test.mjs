import test from 'node:test';
import assert from 'node:assert/strict';
import {compileStrategy} from './ai-strategy-compiler.mjs';
import {parseChatDraft} from './strategy-guidance.mjs';
import {runStrategyDraft} from './strategy-graph.mjs';

test('legacy strategy entry exposes only the native graph implementation',async()=>{
  const native=await import('./agent/graphs/strategy.ts');
  const legacy=await import('./strategy-graph.mjs');
  assert.deepEqual(Object.keys(legacy),['runStrategyDraft']);
  assert.equal(legacy.runStrategyDraft,native.runStrategyDraft);
});

const spec={
  name:'private strategy',symbol:'000001',assetType:'stock',
  entry:{match:'all',conditions:[{left:{kind:'field',name:'close'},op:'cross_above',right:{kind:'sma',period:20},multiplier:1}]},
  exit:{match:'any',conditions:[]},positionPct:30,stopLossPct:5,takeProfitPct:null,maxHoldingBars:10,
  timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'private rationale',
  assumptions:['private note'],unresolved:[],
};
const body={description:'private prompt',modelProvider:'deepseek'};

test('one generation, independent checks join at confirmation with only metadata in trace',async()=>{
  let calls=0;
  const {draft,trace}=await runStrategyDraft({body,generate:async()=>{
    calls++;
    return '```json\n'+JSON.stringify(spec)+'\n```';
  }});
  assert.equal(calls,1);
  assert.deepEqual(draft,compileStrategy(spec));
  assert.deepEqual(trace,{
    plan:'create',steps:['plan','generate','parse','validate','review','confirm'],status:'awaiting_confirmation',
    review:{entryConditions:1,exitConditions:0,riskControls:2,assumptions:1,changedRules:[]},
  });
});

for(const [label,reply] of [
  ['clarification',{reason:'private reason',questions:['private question?']}],
  ['invalid rule',{...spec,positionPct:101}],
  ['broken reply','private invalid JSON'],
  ['unresolved spec',{...spec,unresolved:['private issue']}],
]){
  test(`${label} stops without compilation and preserves the chat contract`,async()=>{
    const raw=typeof reply==='string'?reply:JSON.stringify(reply);
    let calls=0;
    const {draft,trace}=await runStrategyDraft({body,generate:async()=>{calls++;return raw;}});
    assert.equal(calls,1);
    assert.deepEqual(draft,parseChatDraft(raw));
    assert.deepEqual(trace,{plan:'create',steps:['plan','generate','parse','clarify'],status:'needs_clarification'});
  });
}

test('overlapping revisions and creations keep rules and review metadata isolated',async()=>{
  const previousSpec=structuredClone(spec);
  const revised={...spec,positionPct:70,stopLossPct:null};
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const pending=runStrategyDraft({body:{...body,previousSpec},generate:async()=>{
    started.resolve();
    await release.promise;
    return JSON.stringify(revised);
  }});
  await started.promise;
  const other=await runStrategyDraft({body,generate:async()=>JSON.stringify(spec)});
  release.resolve();
  const result=await pending;
  assert.deepEqual(previousSpec,spec);
  assert.deepEqual(result.draft,compileStrategy(revised));
  assert.equal(result.trace.plan,'revise');
  assert.deepEqual(result.trace.review.changedRules,['positionPct','stopLossPct']);
  assert.equal(result.trace.review.riskControls,1);
  assert.deepEqual(other.draft,compileStrategy(spec));
  assert.equal(other.trace.plan,'create');
  assert.deepEqual(other.trace.review.changedRules,[]);
});

test('metering errors propagate unchanged without retries',async()=>{
  const error=Object.assign(new Error('quota'),{status:429});
  let calls=0;
  await assert.rejects(runStrategyDraft({body,generate:async()=>{calls++;throw error;}}),e=>e===error);
  assert.equal(calls,1);
});

test('preserves abort reason before and during generation',async()=>{
  const reason=new Error('disconnected');
  let calls=0;
  await assert.rejects(runStrategyDraft({body,signal:AbortSignal.abort(reason),generate:async()=>{calls++;return '';}}),e=>e===reason);
  assert.equal(calls,0);
  const controller=new AbortController();
  await assert.rejects(runStrategyDraft({body,signal:controller.signal,generate:async()=>{
    calls++;
    controller.abort(reason);
    return JSON.stringify(spec);
  }}),e=>e===reason);
  assert.equal(calls,1);
});
