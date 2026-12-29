import test from 'node:test';
import assert from 'node:assert/strict';
import {execute} from '../platform/pipeline.mjs';

test('agent pipeline preserves stock cards and durable tool evidence',async()=>{
  let result,round=0;const records=[];
  await execute({id:'agent',attempt_id:'attempt',kind:'analysis',owner_id:'owner',input:{agentTools:true,mode:'chat',modelProvider:'deepseek',question:'analyze',conversationId:'conversation',capital:100000},created_at:new Date()},new AbortController().signal,{
    db:{query:async(sql,args)=>{if(sql.startsWith('INSERT INTO tool_runs'))records.push({...args[3]});return {rows:[]};}},
    taskStore:{finish:async(_task,value)=>{result=value;}},send:async()=>{},
    compute:async task=>{assert.equal(task.kind,'analysis');return {symbol:'603893',asOf:'2026-12-10',checks:[],chart:[{date:'2026-12-10'}],plan:{shares:0}};},
    models:{turn:async()=>round++===0?{continuation:[],calls:[{id:'c1',name:'analyze_stock',arguments:'{"symbol":"603893","asOf":"2026-12-10"}'}]}:{text:'analysis complete',continuation:[],calls:[]}}
  });
  assert.equal(result.symbol,'603893');assert.equal(result.chart.length,1);assert.equal(result.toolCalls.length,1);assert.equal(records.length,2);assert.equal(records[1].status,'completed');
});

test('free chat uses model and conversation history without invoking Python',async()=>{
  let result;const tokens=[];
  await execute({id:'chat',kind:'analysis',owner_id:'owner',input:{mode:'chat',question:'能举个例子吗',conversationId:'conversation'},created_at:new Date()},new AbortController().signal,{
    db:{query:async()=>({rows:[{input:{question:'阴线是什么'},result:{narrative:'收盘低于开盘。'}}]})},
    taskStore:{finish:async(_task,value)=>{result=value;}},
    compute:async()=>assert.fail('General discussion must not fetch stock prices'),
    send:async(_task,type,payload)=>{if(type==='token')tokens.push(payload.text);},
    models:{answer:async(_task,messages,_signal,onToken)=>{
      assert.match(messages[0].content,/自由交流/);
      assert.equal(messages[1].content,'阴线是什么');
      assert.equal(JSON.parse(messages.at(-1).content).question,'能举个例子吗');
      await onToken('例如开盘 10 元，收盘 9 元。');return '例如开盘 10 元，收盘 9 元。';
    }}
  });
  assert.equal(result.aiMode,'deepseek');assert.equal(result.type,'message');assert.deepEqual(tokens,[result.narrative]);
});
