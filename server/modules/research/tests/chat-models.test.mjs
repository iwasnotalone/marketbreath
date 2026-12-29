import test from 'node:test';
import assert from 'node:assert/strict';
import {answerWithModel,modelOptions} from '../chat-models.ts';
import {chatSchema} from '../../../platform/schemas.mjs';

test('Responses API uses server configuration, streams only text and preserves usage',async()=>{
  const saved=process.env.CODEXCN_API_KEY;process.env.CODEXCN_API_KEY='test-only-key';
  try{
    let request;const received=[];
    const events=[{type:'response.reasoning_text.delta',delta:'PRIVATE'},{type:'response.output_text.delta',delta:'你好'},
      {type:'response.completed',response:{status:'completed',usage:{input_tokens:5,output_tokens:2}}}];
    const bytes=new TextEncoder().encode(events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n').join(''));
    const fetcher=async(url,options)=>{request={url,...options};return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.slice(i,i+7));c.close();}}));};
    const messages=[{role:'system',content:'Help'},{role:'user',content:'Hi'},{role:'assistant',content:'Hello'},{role:'user',content:'Continue'}];
    const result=await answerWithModel('chatgpt',messages,new AbortController().signal,text=>received.push(text),fetcher);
    const body=JSON.parse(request.body);
    assert.ok(request.url.endsWith('/responses'));assert.equal(body.model,'gpt-6-astra');assert.equal(body.store,false);
    assert.equal(body.reasoning.effort,'medium');assert.equal(body.text.verbosity,'high');assert.deepEqual(body.input,messages);
    assert.deepEqual(received,['你好']);assert.equal(result.value,'你好');assert.equal(result.usage.output_tokens,2);
    assert.ok(!JSON.stringify(modelOptions()).includes('test-only-key'));
    for(const type of ['response.failed','response.incomplete'])await assert.rejects(answerWithModel('chatgpt',messages,new AbortController().signal,()=>{},async()=>new Response('data: '+JSON.stringify({type})+'\n\n')),/未完成/);
    await assert.rejects(answerWithModel('chatgpt',messages,new AbortController().signal,()=>{},async()=>new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n')),/中断/);
    await assert.rejects(answerWithModel('chatgpt',messages,new AbortController().signal,()=>{},async()=>new Response('',{status:401})),error=>error.definitive&&/401/.test(error.message));
  }finally{if(saved===undefined)delete process.env.CODEXCN_API_KEY;else process.env.CODEXCN_API_KEY=saved;}
});
test('untrusted clients cannot select arbitrary model providers',()=>{
  const input={question:'Hi',conversationId:'01000000-0000-4000-8000-000000000001'};
  assert.equal(chatSchema.parse({...input,modelProvider:'chatgpt'}).modelProvider,'chatgpt');
  assert.equal(chatSchema.safeParse({...input,modelProvider:'https://external.invalid'}).success,false);
});
