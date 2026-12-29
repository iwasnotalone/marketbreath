import {ChatMessage} from '@langchain/core/messages';
import {ChatOpenAI} from '@langchain/openai';
import {modelConfig} from '../../modules/research/chat-models.ts';

type Provider = 'deepseek' | 'chatgpt';
type Usage = Record<string, unknown>;
type Definition = {name: string; description?: string; parameters: Record<string, unknown>};
type RawCall = {id: string; type: 'function'; function: {name: string; arguments: string}};
type FunctionCall = {type: 'function_call'; call_id: string; name: string; arguments: string};
type HistoryItem =
  | {role: 'system' | 'user' | 'assistant'; content: string}
  | {role: 'assistant'; content: string | null; tool_calls: RawCall[]}
  | {role: 'tool'; tool_call_id: string; content: string}
  | FunctionCall
  | {type: 'function_call_output'; call_id: string; output: string};
type Completion = {usage?: Usage; choices?: {message?: {role?: string}}[]};
type GatewayResponse = {
  status: string;
  usage?: Usage;
  output?: (FunctionCall | {type: 'message'; content?: {type: string; text?: string}[]} | {type: 'reasoning'})[];
};

function httpError(status: number) {
  return Object.assign(Error(`模型工具调用返回 HTTP ${status}`), {
    definitive: status >= 400 && status < 500, retryable: status === 429,
  });
}

// Some compatible gateways omit the assistant role, which loses tool calls in LangChain.
function completionFetch(fetcher: typeof fetch, onUsage: (usage?: Usage) => void): typeof fetch {
  return async (url, options) => {
    const response = await fetcher(url, options);
    if (!response.ok) return response;
    const data: Completion = await response.json();
    onUsage(data.usage);
    const message = data.choices?.[0]?.message;
    if (message) message.role ??= 'assistant';
    return Response.json(data);
  };
}

async function deepseekTurn(
  c: ReturnType<typeof modelConfig>, state: HistoryItem[], definitions: Definition[],
  signal: AbortSignal, fetcher: typeof fetch, maxOutputTokens: number,
) {
  signal.throwIfAborted();
  // Capture usage before SDK conversion, including malformed or missing choices.
  let usage: Usage | undefined;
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
  const messages = state.map(m => {
    if (!('role' in m)) throw Error('不支持的消息类型');
    return 'tool_calls' in m
    ? new ChatMessage({role: 'assistant', content: m.content ?? '', additional_kwargs: {tool_calls: m.tool_calls}})
    : m;
  });
  let reply;
  try {
    reply = await model.invoke(messages, {signal});
  } catch (error) {
    checkCancellation();
    if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' && error.status) throw httpError(error.status);
    if (usage) throw Object.assign(Error('模型响应未完成'), {usage});
    throw error;
  }
  checkCancellation();
  const {finish_reason} = reply.response_metadata;
  if (finish_reason !== 'stop' && finish_reason !== 'tool_calls') {
    throw Object.assign(Error('模型响应未完成'), {usage});
  }
  const text = reply.content || '';
  const raw = reply.additional_kwargs.tool_calls || [];
  const calls = raw.map(i => ({id: i.id, name: i.function.name, arguments: i.function.arguments}));
  if (!text && !calls.length) throw Object.assign(Error('模型未返回正文或工具调用'), {usage});
  const continuation = [{role: 'assistant', content: text || null, ...(calls.length ? {tool_calls: raw} : {})}];
  return {value: {text, calls, continuation}, usage};
}

export async function agentTurn(
  provider: Provider, state: HistoryItem[], definitions: Definition[], signal: AbortSignal,
  fetcher: typeof fetch = fetch, {maxOutputTokens = 4000} = {},
) {
  const c = modelConfig(provider);
  if (!c.key) throw new Error('模型尚未配置 API Key');
  signal = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  if (c.id === 'deepseek') return deepseekTurn(c, state, definitions, signal, fetcher, maxOutputTokens);

  const body = {
    model: c.model, input: state, store: false, stream: true, max_output_tokens: maxOutputTokens,
    tools: definitions.length ? definitions.map(t => ({type: 'function', ...t, strict: false})) : undefined,
    reasoning: {effort: process.env.CODEXCN_REASONING_EFFORT || 'medium'},
    text: {verbosity: process.env.CODEXCN_VERBOSITY || 'high'},
  };
  const response = await fetcher(c.baseURL.replace(/\/$/, '') + '/responses', {
    method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + c.key},
    body: JSON.stringify(body), signal,
  });
  if (!response.ok) throw httpError(response.status);
  if (!response.body) throw Error('模型响应中断');
  const data = await readCompletion(response.body);
  const output = data.output || [];
  const calls = output.filter(i => i.type === 'function_call')
    .map(i => ({id: i.call_id, name: i.name, arguments: i.arguments}));
  const text = output.filter(i => i.type === 'message').flatMap(i => i.content || [])
    .filter(i => i.type === 'output_text').map(i => i.text).join('');
  const continuation: HistoryItem[] = [];
  if (text) continuation.push({role: 'assistant', content: text});
  for (const call of calls) {
    continuation.push({type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments});
  }
  signal.throwIfAborted();
  if (!text && !calls.length) throw Error('模型未返回正文或工具调用');
  return {value: {text, calls, continuation}, usage: data.usage};
}

async function readCompletion(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data: GatewayResponse | undefined;
  function handle(block: string) {
    const raw = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
    if (!raw || raw === '[DONE]') return;
    const event: {type: string; response?: GatewayResponse} = JSON.parse(raw);
    if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) {
      throw Object.assign(Error('模型响应未完成'), {usage: event.response?.usage});
    }
    if (event.type === 'response.completed') data = event.response;
  }
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, {stream: true});
    buffer = buffer.replace(/\r\n/g, '\n');
    let at;
    while ((at = buffer.indexOf('\n\n')) >= 0) {
      handle(buffer.slice(0, at));
      buffer = buffer.slice(at + 2);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handle(buffer);
  if (data?.status !== 'completed') throw Error('模型响应中断');
  return data;
}

export function toolOutput(provider: Provider, id: string, result: unknown): HistoryItem {
  const output = JSON.stringify(result);
  return provider === 'chatgpt' ? {type: 'function_call_output', call_id: id, output}
    : {role: 'tool', tool_call_id: id, content: output};
}
