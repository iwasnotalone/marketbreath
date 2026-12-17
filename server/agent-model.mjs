import {ChatMessage} from '@langchain/core/messages';
import {ChatOpenAI} from '@langchain/openai';
import {modelConfig} from './chat-models.mjs';

function httpError(status) {
  return Object.assign(Error(`模型工具调用返回 HTTP ${status}`), {
    definitive: status >= 400 && status < 500, retryable: status === 429,
  });
}

// Some compatible gateways omit the assistant role, which loses tool calls in LangChain.
function completionFetch(fetcher, onUsage) {
  return async (url, options) => {
    const response = await fetcher(url, options);
    if (!response.ok) return response;
    const data = await response.json();
    onUsage(data.usage);
    const message = data.choices?.[0]?.message;
    if (message) message.role ??= 'assistant';
    return Response.json(data);
  };
}

async function deepseekTurn(c, state, definitions, signal, fetcher, maxOutputTokens) {
  signal.throwIfAborted();
  // Capture usage before SDK conversion, including malformed or missing choices.
  let usage;
  function checkCancellation() {
    if (signal.aborted && usage) {
      const reason = signal.reason;
      throw Object.assign(new Error(reason?.message || '请求取消'), {name: reason?.name || 'AbortError', usage});
    }
    signal.throwIfAborted();
  }
  const client = new ChatOpenAI({
    model: c.model, apiKey: c.key, maxTokens: maxOutputTokens, maxRetries: 0, timeout: 180000,
    configuration: {baseURL: c.baseURL, fetch: completionFetch(fetcher, value => { usage = value; }), maxRetries: 0},
    modelKwargs: c.model === 'deepseek-v4-pro' ? {thinking: {type: 'disabled'}} : {},
  });
  const model = definitions.length
    ? client.bindTools(definitions.map(fn => ({type: 'function', function: fn})))
    : client;
  // Preserve raw argument strings, including malformed JSON the agent must reject.
  const messages = state.map(m => m.role === 'assistant' && m.tool_calls
    ? new ChatMessage({role: 'assistant', content: m.content ?? '', additional_kwargs: {tool_calls: m.tool_calls}})
    : m);
  let reply;
  try {
    reply = await model.invoke(messages, {signal});
  } catch (error) {
    checkCancellation();
    if (error.status) throw httpError(error.status);
    if (usage) throw Object.assign(Error('模型响应未完成'), {usage});
    throw error;
  }
  checkCancellation();
  const {finish_reason} = reply.response_metadata;
  if (!['stop', 'tool_calls'].includes(finish_reason)) {
    throw Object.assign(Error('模型响应未完成'), {usage});
  }
  const text = reply.content || '';
  const raw = reply.additional_kwargs.tool_calls || [];
  const calls = raw.map(i => ({id: i.id, name: i.function.name, arguments: i.function.arguments}));
  if (!text && !calls.length) throw Object.assign(Error('模型未返回正文或工具调用'), {usage});
  const continuation = [{role: 'assistant', content: text || null, ...(calls.length ? {tool_calls: raw} : {})}];
  return {value: {text, calls, continuation}, usage};
}

// Native function calls; only public text and function items enter conversation state.
export async function agentTurn(provider,state,definitions,signal,fetcher=fetch,{maxOutputTokens=4000}={}){
  const c=modelConfig(provider);
  if(!c.key)throw new Error('模型尚未配置 API Key');
  signal=AbortSignal.any([signal,AbortSignal.timeout(180000)]);
  if(c.id==='deepseek')return deepseekTurn(c,state,definitions,signal,fetcher,maxOutputTokens);
  // The Responses gateway requires SSE completion events and public-only continuation items.
  const body={model:c.model,input:state,store:false,stream:true,max_output_tokens:maxOutputTokens,tools:definitions.map(t=>({type:'function',...t,strict:false})),reasoning:{effort:process.env.CODEXCN_REASONING_EFFORT||'medium'},text:{verbosity:process.env.CODEXCN_VERBOSITY||'high'}};
  if(!definitions.length)delete body.tools;
  const response=await fetcher(c.baseURL.replace(/\/$/,'')+'/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.key},body:JSON.stringify(body),signal});
  if(!response.ok)throw httpError(response.status);
  let data;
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
export function toolOutput(provider,id,result){const output=JSON.stringify(result);return provider==='chatgpt'?{type:'function_call_output',call_id:id,output}:{role:'tool',tool_call_id:id,content:output};}
