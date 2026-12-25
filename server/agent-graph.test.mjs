import test from 'node:test';
import assert from 'node:assert/strict';
import * as agent from './research-agent.mjs';

const analyze = (id, symbol = '603893') => ({
  id: String(id), name: 'analyze_stock', arguments: JSON.stringify({symbol, asOf:'2026-12-10'}),
});
const request = (...calls) => ({calls, continuation:[{role:'assistant', content:'继续分析'}]});
const answer = {text:'完成', calls:[], continuation:[]};
const withoutTimes = ({startedAt, finishedAt, ...entry}) => structuredClone(entry);

// Snapshot at callback time: the executor may later mutate the same entry and history.
async function scenario(engine, {turn, compute, id = 'A', provider = 'deepseek', aborted = false}) {
  const controller = new AbortController();
  if (aborted) controller.abort(Error('已取消'));
  const task = {id, input:{modelProvider:provider, capital:100000}};
  const trace = [];
  let rounds = 0, computations = 0;
  const models = {async turn(current, state, tools, signal) {
    trace.push(['model', current.id, structuredClone(state), tools.map(tool => tool.name), signal.aborted]);
    return turn(++rounds, state);
  }};
  try {
    const result = await agent.runAgent(task, [{role:'user', content:id}], controller.signal, {
      engine, models, constraints:{maxPositionPct:10},
      compute:async () => {
        trace.push(['compute', ++computations]);
        return compute ? compute(controller, computations) : {plan:{shares:1000, entryCap:100}};
      },
      progress:async message => trace.push(['progress', message]),
      record:async entry => trace.push(['record', withoutTimes(entry)]),
    });
    return {trace, rounds, computations, result:{...result, toolCalls:result.toolCalls.map(withoutTimes)}};
  } catch (error) {
    return {trace, rounds, computations, error:error.message};
  }
}

async function compare(options) {
  const legacy = await scenario('legacy', options);
  const graph = await scenario('langgraph', options);
  assert.deepEqual(graph, legacy);
  return graph;
}

const modelTurns = run => run.trace.filter(([event]) => event === 'model');
const statuses = run => run.trace.filter(([event]) => event === 'record').map(([, entry]) => entry.status);

test('engine defaults to langgraph, respects environment and explicit selection, rejects unknown names', () => {
  const previous = process.env.RESEARCH_AGENT_ENGINE;
  try {
    delete process.env.RESEARCH_AGENT_ENGINE;
    assert.equal(agent.resolveAgentEngine(), 'langgraph');
    process.env.RESEARCH_AGENT_ENGINE = 'legacy';
    assert.equal(agent.resolveAgentEngine(), 'legacy');
    assert.equal(agent.resolveAgentEngine('langgraph'), 'langgraph');
    assert.throws(() => agent.resolveAgentEngine('typo'));
  } finally {
    if (previous === undefined) delete process.env.RESEARCH_AGENT_ENGINE;
    else process.env.RESEARCH_AGENT_ENGINE = previous;
  }
});

test('runAgent rejects an unknown engine before calling the model', async () => {
  const run = await scenario('typo', {turn:() => answer});
  assert.ok(run.error);
  assert.deepEqual(run.trace, []);
});

test('direct reply needs no tool or persistence', async () => {
  const run = await compare({turn:() => answer});
  assert.deepEqual(run.result, {narrative:'完成', toolCalls:[]});
  assert.deepEqual(run.trace.map(([event]) => event), ['model']);
});

for (const provider of ['deepseek', 'chatgpt']) {
  test(`${provider}: invalid call, retry, constrained result and cache preserve call bindings`, async () => {
    const run = await compare({provider, turn:n => n === 1
      ? request({id:'bad', name:'exec', arguments:'{}'}, analyze(1))
      : n === 2 ? request(analyze(2)) : answer});
    assert.equal(run.computations, 1);
    assert.deepEqual(statuses(run), ['started','failed','started','completed','started','completed']);
    assert.equal(run.result.toolCalls[2].cached, true);
    const history = modelTurns(run).at(-1)[2];
    const outputs = history.filter(m => m.role === 'tool' || m.type === 'function_call_output');
    assert.deepEqual(outputs.map(m => m.tool_call_id ?? m.call_id), ['bad','1','2']);
    assert.equal(JSON.parse(outputs[2].content ?? outputs[2].output).plan.shares, 0);
  });
}

test('eight calls exhaust the budget even within one batch', async () => {
  const calls = Array.from({length:9}, (_, i) => analyze(i, String(600000 + i)));
  const run = await compare({turn:n => n === 1 ? request(...calls) : answer});
  assert.equal(run.computations, 8);
  assert.equal(run.result.toolCalls[8].status, 'failed');
  assert.match(run.result.toolCalls[8].error, /上限/);
  assert.deepEqual(modelTurns(run).map(turn => turn[3].length > 0), [true,false]);
});

test('seventh turn disables tools and bounds a model that keeps calling', async () => {
  const run = await compare({turn:n => request(analyze(n))});
  assert.deepEqual(modelTurns(run).map(turn => turn[3].length > 0), [true,true,true,true,true,true,false]);
  assert.equal(run.result.toolCalls.length, 7);
  assert.match(run.result.narrative, /上限/);
});

test('failed computation feeds back an error and is not cached', async () => {
  const run = await compare({turn:n => n < 3 ? request(analyze(n)) : answer,
    compute:(_, n) => { if (n === 1) throw Error('行情不可用'); return {plan:{shares:0}}; }});
  assert.equal(run.computations, 2);
  assert.deepEqual(JSON.parse(modelTurns(run)[1][2].at(-1).content), {error:'行情不可用'});
  assert.deepEqual(statuses(run), ['started','failed','started','completed']);
});

test('model failure propagates without retry', async () => {
  const run = await compare({turn:() => { throw Error('模型不可用'); }});
  assert.equal(run.error, '模型不可用');
  assert.equal(run.rounds, 1);
});

test('pre-cancelled runs produce no side effects', async () => {
  const run = await compare({aborted:true, turn:() => answer});
  assert.equal(run.error, '已取消');
  assert.deepEqual(run.trace, []);
});

test('cancellation during computation persists cancellation and stops the batch', async () => {
  const run = await compare({turn:() => request(analyze(1), analyze(2)), compute:controller => {
    controller.abort(Error('已取消'));
    controller.signal.throwIfAborted();
  }});
  assert.equal(run.error, '已取消');
  assert.deepEqual(statuses(run), ['started','cancelled']);
  assert.equal(run.rounds, 1);
});

test('concurrent tasks with identical calls keep separate histories, records and caches', async () => {
  async function pair(engine) {
    const {promise, resolve} = Promise.withResolvers();
    let arrived = 0;
    return Promise.all(['A','B'].map(id => scenario(engine, {id,
      turn:n => n <= 2 ? request(analyze(n)) : answer,
      compute:async () => {
        if (++arrived === 2) resolve();
        await promise;
        return {owner:id, plan:{shares:0}};
      },
    })));
  }
  const runs = await pair('langgraph');
  assert.deepEqual(runs, await pair('legacy'));
  for (const [index, run] of runs.entries()) {
    const id = ['A','B'][index];
    assert.equal(run.computations, 1);
    assert.deepEqual(run.result.toolCalls.map(c => c.result.owner), [id,id]);
    assert.equal(run.result.toolCalls[1].cached, true);
    for (const [, taskId, history] of modelTurns(run)) {
      assert.equal(taskId, id);
      assert.deepEqual(history.filter(m => m.role === 'user').map(m => m.content), [id]);
    }
  }
});

test('compatibility exports share the TS implementation; completed checkpoints never replay nodes', async () => {
  await assert.doesNotReject(import('./agent/research-agent.ts'));
  const core = await import('./agent/research-agent.ts');
  const graph = await import('./agent/graphs/research.ts');
  assert.equal(agent.runAgent, core.runAgent);
  assert.equal(agent.resolveAgentEngine, core.resolveAgentEngine);
  assert.equal((await import('./research-graph.mjs')).runGraph, graph.runGraph);
  const state = {history:[], records:[], calls:[], round:1, count:0, narrative:'done', resume:'end'};
  const unexpected = async () => assert.fail('replayed completed node');
  assert.deepEqual(await graph.runGraph(state, {model:unexpected, tools:unexpected, maxRounds:2}), state);
});
