import {modelConfig} from './chat-models.mjs';

// Native function calls; only public text and function items enter conversation state.
export async function agentTurn(provider,state,definitions,signal,fetcher=fetch,{maxOutputTokens=4000}={}){
  const c=modelConfig(provider),responses=c.id==='chatgpt';
  if(!c.key)throw new Error('模型尚未配置 API Key');
  const body=responses?{model:c.model,input:state,store:false,stream:true,max_output_tokens:maxOutputTokens,tools:definitions.map(t=>({type:'function',...t,strict:false})),reasoning:{effort:process.env.CODEXCN_REASONING_EFFORT||'medium'},text:{verbosity:process.env.CODEXCN_VERBOSITY||'high'}}:{model:c.model,messages:state,stream:false,tools:definitions.map(t=>({type:'function',function:t})),max_tokens:maxOutputTokens};
  if(c.model==='deepseek-v4-pro')body.thinking={type:'disabled'};
  if(!definitions.length)delete body.tools;
  const response=await fetcher(c.baseURL.replace(/\/$/,'')+(responses?'/responses':'/chat/completions'),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.key},body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])});
  if(!response.ok){const e=new Error(`模型工具调用返回 HTTP ${response.status}`);e.definitive=response.status>=400&&response.status<500;e.retryable=response.status===429;throw e;}
  let data;
  if(responses){
    const decoder=new TextDecoder();let buffer='';
    const handle=block=>{const raw=block.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n');if(!raw||raw==='[DONE]')return;const e=JSON.parse(raw);if(['error','response.failed','response.incomplete'].includes(e.type))throw Object.assign(Error('模型响应未完成'),{usage:e.response?.usage});if(e.type==='response.completed')data=e.response;};
    for await(const chunk of response.body){buffer+=decoder.decode(chunk,{stream:true});buffer=buffer.replace(/\r\n/g,'\n');let at;while((at=buffer.indexOf('\n\n'))>=0){handle(buffer.slice(0,at));buffer=buffer.slice(at+2);}}
    buffer+=decoder.decode();if(buffer.trim())handle(buffer);
    if(data?.status!=='completed')throw Error('模型响应中断');
    const calls=(data.output||[]).filter(i=>i.type==='function_call').map(i=>({id:i.call_id,name:i.name,arguments:i.arguments}));
    const text=(data.output||[]).filter(i=>i.type==='message').flatMap(i=>i.content||[]).filter(i=>i.type==='output_text').map(i=>i.text).join('');
    const continuation=[...(text?[{role:'assistant',content:text}]:[]),...calls.map(i=>({type:'function_call',call_id:i.id,name:i.name,arguments:i.arguments}))];
    signal.throwIfAborted();if(!text&&!calls.length)throw Error('模型未返回正文或工具调用');
    return {value:{text,calls,continuation},usage:data.usage};
  }
  data=await response.json();const choice=data.choices?.[0],m=choice?.message;
  if(!m||!['stop','tool_calls'].includes(choice.finish_reason))throw Object.assign(Error('模型响应未完成'),{usage:data.usage});
  const calls=(m.tool_calls||[]).map(i=>({id:i.id,name:i.function.name,arguments:i.function.arguments}));
  if(!m.content&&!calls.length)throw Error('模型未返回正文或工具调用');
  return {value:{text:m.content||'',calls,continuation:[{role:'assistant',content:m.content||null,...(calls.length?{tool_calls:m.tool_calls}:{})}]},usage:data.usage};
}
export function toolOutput(provider,id,result){const output=JSON.stringify(result);return provider==='chatgpt'?{type:'function_call_output',call_id:id,output}:{role:'tool',tool_call_id:id,content:output};}
