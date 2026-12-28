import test from 'node:test';
import assert from 'node:assert/strict';
import {agentTurn,toolOutput} from '../models/adapter.ts';
import {validateTool,toolDefinitions} from '../tools/research.ts';
import {runAgent} from '../research-agent.ts';
const signal=new AbortController().signal;
test('tool allowlist and date bounds',()=>{
  for(const [name,args] of [['exec',{code:'x'}],['find_stock',{query:'603893',command:'x'}],['get_stock_daily',{symbol:'603893',start:'2026-02-30',end:'2026-03-01'}],['backtest_ma',{symbol:'603893',start:'2026-01-01',end:'2026-03-01',fast:20,slow:10}]])assert.throws(()=>validateTool(name,args));
  assert.equal(toolDefinitions.length,6);
});
test('Responses binds function outputs and excludes reasoning',async()=>{
  process.env.CODEXCN_API_KEY='fake-test-key';let body;
  const response={status:'completed',output:[{type:'reasoning',summary:[{text:'PRIVATE'}]},{type:'function_call',call_id:'c1',name:'find_stock',arguments:'{"query":"603893"}'}]};
  const result=await agentTurn('chatgpt',[{role:'user',content:'test'}],toolDefinitions,signal,async(_url,options)=>{body=JSON.parse(options.body);return new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\n');});
  assert.equal(body.store,false);assert.equal(result.value.calls[0].id,'c1');assert.ok(!JSON.stringify(result).includes('PRIVATE'));assert.equal(toolOutput('chatgpt','c1',{}).call_id,'c1');
  await assert.rejects(agentTurn('chatgpt',[],[],signal,async()=>new Response('data: '+JSON.stringify({type:'response.incomplete'})+'\n\n')));
});
test('DeepSeek uses native tools and ignores reasoning content',async()=>{
  process.env.DEEPSEEK_API_KEY='fake-test-key';let body;
  const result=await agentTurn('deepseek',[],toolDefinitions,signal,async(_url,options)=>{body=JSON.parse(options.body);return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,reasoning_content:'PRIVATE',tool_calls:[{id:'c2',type:'function',function:{name:'find_stock',arguments:'{}'}}]}}]});});
  assert.equal(body.tools[0].type,'function');assert.equal(result.value.calls[0].id,'c2');assert.ok(!JSON.stringify(result).includes('PRIVATE'));assert.equal(toolOutput('deepseek','c2',{}).tool_call_id,'c2');
});
test('agent recovers tool errors, reuses data and enforces constraints',async()=>{
  let rounds=0,computations=0;const log=[];
  const task={input:{modelProvider:'deepseek',capital:100000}};
  const models={turn:async(_task,state)=>{
    if(rounds++===0)return {continuation:[],calls:[{id:'1',name:'exec',arguments:'{}'},{id:'2',name:'analyze_stock',arguments:'{"symbol":"603893","asOf":"2026-12-10"}'},{id:'3',name:'analyze_stock',arguments:'{"symbol":"603893","asOf":"2026-12-10"}'}]};
    assert.equal(JSON.parse(state.at(-1).content).plan.shares,0);return {text:'done',calls:[],continuation:[]};
  }};
  const result=await runAgent(task,[],signal,{models,constraints:{maxPositionPct:10},compute:async()=>{computations++;return {plan:{shares:1000,entryCap:100}};},record:async e=>log.push({...e})});
  assert.equal(result.narrative,'done');assert.equal(computations,1);assert.equal(result.toolCalls[0].status,'failed');assert.equal(result.toolCalls[2].cached,true);assert.equal(log.length,6);
});
test('casual chat needs no tools; runaway model is bounded',async()=>{
  const task={input:{modelProvider:'deepseek'}};
  const r=await runAgent(task,[],signal,{models:{turn:async()=>({text:'hello',continuation:[],calls:[]})},compute:()=>{throw Error('unexpected');}});assert.equal(r.toolCalls.length,0);
  let calls=0;await runAgent(task,[],signal,{models:{turn:async()=>{calls++;return {continuation:[],calls:[{id:String(calls),name:'exec',arguments:'{}'}]};}}});assert.equal(calls,7);
});
