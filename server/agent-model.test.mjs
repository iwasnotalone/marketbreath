import assert from 'node:assert/strict';
import test from 'node:test';
import {agentTurn, toolOutput} from './agent-model.mjs';

process.env.DEEPSEEK_API_KEY = 'test';
process.env.DEEPSEEK_BASE_URL = 'https://deepseek.invalid/v1/';
process.env.DEEPSEEK_MODEL = 'deepseek-v4-pro';
const signal = new AbortController().signal;
const definitions = [{name: 'lookup', description: 'lookup', parameters: {type: 'object'}}];
const usage = {prompt_tokens: 42, completion_tokens: 9, prompt_cache_hit_tokens: 10};
function completion(message, finish_reason = 'stop') {
  return Response.json({choices: [{message: {role: 'assistant', ...message}, finish_reason}], usage});
}

test('DeepSeek preserves raw tools and usage over two turns', async () => {
  const state = [{role: 'user', content: 'test'}];
  const raw = ['{ "query": "abc" }', '{bad'].map((args, index) => ({
    id: 'call-' + index, type: 'function', function: {name: 'lookup', arguments: args},
  }));
  let body;
  const first = await agentTurn('deepseek', state, definitions, signal, async (url, options) => {
    assert.equal(url, 'https://deepseek.invalid/v1/chat/completions');
    body = JSON.parse(options.body);
    return completion({content: null, tool_calls: raw, reasoning_content: 'private'}, 'tool_calls');
  }, {maxOutputTokens: 123});
  assert.deepEqual(body.tools, [{type: 'function', function: definitions[0]}]);
  assert.equal(body.max_tokens, 123);
  assert.equal(body.stream, false);
  assert.deepEqual(body.thinking, {type: 'disabled'});
  assert.deepEqual(first.usage, usage);
  assert.deepEqual(first.value.calls, raw.map(item => ({id: item.id, ...item.function})));
  assert.deepEqual(first.value.continuation, [{role: 'assistant', content: null, tool_calls: raw}]);
  const outputs = raw.map(item => toolOutput('deepseek', item.id, {}));
  const history = [...state, ...first.value.continuation, ...outputs];
  const last = await agentTurn('deepseek', history, [], signal, async (_, options) => {
    body = JSON.parse(options.body);
    return completion({content: 'done'});
  });
  assert.equal(body.tools, undefined);
  assert.deepEqual(body.messages[1].tool_calls, raw);
  assert.deepEqual(body.messages.slice(2), outputs);
  assert.equal(last.value.text, 'done');
  assert.deepEqual(last.usage, usage);
});

test('DeepSeek rejects truncated and empty answers with billable usage', async () => {
  await assert.rejects(agentTurn('deepseek', [], [], signal, async () =>
    Response.json({choices: [], usage})), {usage});
  for (const finish of ['length', 'stop']) {
    await assert.rejects(agentTurn('deepseek', [], [], signal, async () =>
      completion({content: finish === 'length' ? 'partial' : null}, finish)), {usage});
  }
});

test('DeepSeek classifies errors without SDK retries or provider error text', async () => {
  for (const status of [401, 429, 503]) {
    let attempts = 0;
    await assert.rejects(agentTurn('deepseek', [], [], signal, async () => {
      attempts++;
      return Response.json({error: {message: 'private'}}, {status});
    }), {message: '模型工具调用返回 HTTP ' + status, definitive: status < 500, retryable: status === 429});
    assert.equal(attempts, 1);
  }
});

test('late cancellation retains usage for billing', async () => {
  const controller = new AbortController();
  await assert.rejects(agentTurn('deepseek', [], [], controller.signal, async () => ({
    ok:true,
    async json(){
      return {get usage(){queueMicrotask(()=>controller.abort());return usage;},
        choices:[{finish_reason:'stop',message:{role:'assistant',content:'ok'}}]};
    },
  })), {name:'AbortError',usage});
});

test('DeepSeek propagates caller cancellation and timeouts', async () => {
  for (const name of ['AbortError', 'TimeoutError']) {
    const controller = new AbortController();
    let request;
    await assert.rejects(agentTurn('deepseek', [], [], controller.signal, async (_, options) => {
      request = options.signal;
      controller.abort(new DOMException('cancel', name));
      request.throwIfAborted();
    }), {name});
    assert.equal(request.aborted, true);
  }
});

test('legacy entry exposes the native TS adapter unchanged', async () => {
  const adapter = await import('./agent/models/adapter.ts');
  assert.equal(agentTurn, adapter.agentTurn);
  assert.equal(toolOutput, adapter.toolOutput);
});

test('Responses keeps public continuation and incomplete-event usage', async () => {
  process.env.CODEXCN_API_KEY = 'test';
  const call = {type: 'function_call', call_id: '1', name: 'lookup', arguments: '{bad'};
  const output = [{type: 'reasoning'}, {type: 'message', content: [{type: 'output_text', text: 'ok'}]}, call];
  const turn = type => agentTurn('chatgpt', [], definitions, signal, async () =>
    new Response('data: ' + JSON.stringify({type, response: {status: 'completed', output, usage}}) + '\r\n\r\n'));
  const result = await turn('response.completed');
  assert.deepEqual(result.value.continuation, [{role: 'assistant', content: 'ok'}, call]);
  assert.deepEqual(result.usage, usage);
  assert.deepEqual(toolOutput('chatgpt', '1', {}), {type: 'function_call_output', call_id: '1', output: '{}'});
  await assert.rejects(turn('response.incomplete'), {usage});
});
