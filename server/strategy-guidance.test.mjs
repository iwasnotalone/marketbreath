import test from 'node:test';
import assert from 'node:assert/strict';
import {parseChatDraft} from './strategy-guidance.mjs';

const guidance={reason:'缺少仓位',questions:['买入时使用多少仓位？']};
test('chat accepts a clarification without a placeholder spec',()=>{
  assert.deepEqual(parseChatDraft(JSON.stringify(guidance)),{guidance});
});

const spec={name:'Breakout',symbol:'000001',entry:{match:'all',conditions:[{left:{kind:'field',name:'close'},op:'cross_above',right:{kind:'sma',period:20},multiplier:1}]},exit:{match:'any',conditions:[]},positionPct:30,stopLossPct:5,takeProfitPct:null,maxHoldingBars:10,timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'Test',assumptions:[],unresolved:[]};
test('chat preserves valid drafts including unresolved notes',()=>{
  for(const unresolved of [[],['暂不支持分钟线']]){
    const result=parseChatDraft('```json\n'+JSON.stringify({...spec,unresolved})+'\n```');
    assert.deepEqual(result.spec.unresolved,unresolved);
    assert.equal(result.spec.positionPct,30);
  }
});
test('schema failures ask targeted questions without exposing internal detail',()=>{
  for(const [change,topic] of [[{positionPct:101},/仓位/],[{entry:spec.exit},/买入/],
    [{stopLossPct:null,maxHoldingBars:null},/退出|卖出/],[{symbol:'PRIVATE'},/代码/]]){
    const result=parseChatDraft(JSON.stringify({...spec,...change}));
    assert.match(result.guidance.questions[0],topic);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|positionPct|Zod/);
    assert.ok(!result.spec);
  }
});
test('broken or excessive model replies receive bounded safe guidance',()=>{
  for(const text of ['PRIVATE',JSON.stringify({...guidance,reason:'PRIVATE'.repeat(100)}),
    JSON.stringify({reason:'PRIVATE',questions:Array(5).fill('怎么办？')}),JSON.stringify({...guidance,questions:[' ']})]){
    const result=parseChatDraft(text);
    assert.match(result.guidance.questions[0],/？/);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  }
});
