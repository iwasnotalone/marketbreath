import {ChatOpenAI} from '@langchain/openai';

export function modelConfig(provider='deepseek') {
  if(provider==='chatgpt')return {id:'chatgpt',label:'ChatGPT · codexcn',model:process.env.CODEXCN_MODEL||'gpt-6-astra',key:process.env.CODEXCN_API_KEY,baseURL:process.env.CODEXCN_BASE_URL||'https://api3.codexcn.com/v1'};
  if(provider!=='deepseek')throw new Error('不支持的模型选项');
  return {id:'deepseek',label:'DeepSeek',model:process.env.DEEPSEEK_MODEL||'deepseek-v4-pro',key:process.env.DEEPSEEK_API_KEY,baseURL:process.env.DEEPSEEK_BASE_URL||'https://api.deepseek.com'};
}
export function modelOptions(){return ['deepseek','chatgpt'].map(id=>{const c=modelConfig(id);return {id,label:c.label,model:c.model,configured:Boolean(c.key)};});}

type Output = {type:string;content?:{type:string;text?:string}[]};
export async function answerWithModel(provider:string,messages:unknown,signal:AbortSignal,onToken:(text:string)=>unknown,fetcher=fetch,{maxOutputTokens=2000}={}){
  const config=modelConfig(provider);
  if(!config.key)throw new Error(`${config.label} 尚未配置 API Key`);
  if(config.id==='deepseek'){
    const modelKwargs=config.model==='deepseek-v4-pro'?{thinking:{type:'disabled'}}:{};
    const client=new ChatOpenAI({model:config.model,modelKwargs,apiKey:config.key,temperature:0.2,maxTokens:maxOutputTokens,timeout:maxOutputTokens>2000?180000:60000,maxRetries:0,configuration:{baseURL:config.baseURL}});
    let value='',usage=null,finishReason;
    for await(const chunk of await client.stream(messages as Parameters<ChatOpenAI['stream']>[0],{signal})){
      if(chunk.usage_metadata)usage=chunk.usage_metadata;
      finishReason=chunk.response_metadata?.finish_reason??finishReason;
      if(typeof chunk.content==='string'&&chunk.content){value+=chunk.content;await onToken(chunk.content);}
    }
    if(!value.trim())throw new Error('模型未返回可展示内容');
    return {value,usage,finishReason};
  }
  const response=await fetcher(config.baseURL.replace(/\/$/,'')+'/responses',{
    method:'POST',headers:{'Content-Type':'application/json',Accept:'text/event-stream',Authorization:'Bearer '+config.key},
    body:JSON.stringify({model:config.model,input:messages,stream:true,store:false,max_output_tokens:maxOutputTokens,
      reasoning:{effort:process.env.CODEXCN_REASONING_EFFORT||'medium'},text:{verbosity:process.env.CODEXCN_VERBOSITY||'high'}}),
    signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])
  });
  if(!response.ok)throw Object.assign(new Error(`ChatGPT / codexcn 返回 HTTP ${response.status}`),{definitive:response.status>=400&&response.status<500,retryable:response.status===429});
  if(!response.body)throw new Error('ChatGPT 未返回响应流');
  let value='',usage=null,completed=false,buffer='';
  async function handle(block:string){
    const raw=block.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
    if(!raw||raw==='[DONE]')return;
    const event=JSON.parse(raw);
    if(event.type==='response.output_text.delta'&&typeof event.delta==='string'){value+=event.delta;await onToken(event.delta);}
    if(['error','response.failed','response.incomplete'].includes(event.type))throw Object.assign(new Error('ChatGPT 响应未完成，请查看执行记录后重试'),{usage:event.response?.usage});
    if(event.type==='response.completed'){
      if(event.response?.status&&event.response.status!=='completed')throw new Error('ChatGPT 响应状态未完成');
      completed=true;usage=event.response?.usage||null;
      if(!value){
        const output:Output[]=event.response?.output||[];
        const text=output.filter(item=>item.type==='message').flatMap(item=>item.content||[]).filter(item=>item.type==='output_text').map(item=>item.text||'').join('');
        if(text){value=text;await onToken(text);}
      }
    }
  }
  const decoder=new TextDecoder();
  for await(const chunk of response.body){
    buffer+=decoder.decode(chunk,{stream:true});buffer=buffer.replace(/\r\n/g,'\n');
    let end;while((end=buffer.indexOf('\n\n'))>=0){const block=buffer.slice(0,end);buffer=buffer.slice(end+2);await handle(block);}
  }
  buffer+=decoder.decode();if(buffer.trim())await handle(buffer);
  signal.throwIfAborted();
  if(!completed||!value.trim())throw new Error('ChatGPT 响应中断或没有返回正文');
  return {value,usage};
}
