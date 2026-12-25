import assert from 'node:assert/strict';
import test from 'node:test';
import {createToolExecutor} from './agent-node.mjs';
import {createResearchTools,toolDefinitions} from './agent-tools.mjs';
import {z} from 'zod';

test('legacy exports share the typed registry and isolate concurrent research tasks',async()=>{
  await assert.doesNotReject(import('./agent/tools/research.ts'));
  const registry=await import('./agent/tools/research.ts');
  const node=await import('./agent/nodes/tools.ts');
  assert.equal(node.createToolExecutor,createToolExecutor);
  assert.equal(registry.toolDefinitions,toolDefinitions);
  assert.equal(registry.createResearchTools,createResearchTools);
  const execute=id=>createToolExecutor({id,input:{privateRule:id}},new AbortController().signal,null,{
    compute:async ({id,input})=>({id,input})
  });
  const args={symbol:'600000',asOf:'2024-01-05'};
  assert.deepEqual(await Promise.all(['a','b'].map(id=>execute(id)('same','analyze_stock',args))),
    ['a','b'].map(id=>({id,input:{privateRule:id,...args}})));
});

test('LangChain tools use the research catalog and strict argument schemas',()=>{
  const tools=createResearchTools(()=>{});
  assert.deepEqual(tools.map(({name,description,schema})=>({
    name,description,parameters:z.toJSONSchema(schema,{target:'draft-7'})
  })),toolDefinitions);
});

test('ToolNode preserves raw output, task context and position limits once per call',async()=>{
  const {signal}=new AbortController();
  const progress=()=>{};
  const result={trades:[],metrics:{returnPct:null}};
  const inputs=[];
  const execute=createToolExecutor({id:'t',input:{capital:50000}},signal,progress,{
    constraints:{maxPositionPct:7},
    compute:async (task,receivedSignal,callback)=>{
      assert.equal(receivedSignal,signal);
      assert.equal(callback,progress);
      assert.equal(task.id,'t');
      inputs.push(task.input);
      return result;
    }
  });
  const args={symbol:'600000',start:'2024-01-01',end:'2024-01-31',fast:5,slow:10};
  assert.equal(await execute('c1','backtest_ma',args),result);
  assert.equal(await execute('c2','find_stock',{query:'浦发'}),result);
  assert.deepEqual(inputs,[
    {...args,capital:50000,allocationPct:7,commissionBps:3,stampTaxBps:5,slippageBps:10},
    {tool:'find_stock',query:'浦发'}
  ]);
});

test('ToolNode rejects invalid inputs and propagates computation errors verbatim',async()=>{
  const failure=new Error('缺少有效交易日');
  let calls=0;
  const execute=createToolExecutor({},new AbortController().signal,null,{
    compute:async ()=>{calls++;throw failure;}
  });
  await assert.rejects(execute('c1','find_stock',{query:'浦发',extra:true}));
  await assert.rejects(execute('c2','get_market_context',{start:'2024-01-31',end:'2024-01-01'}),/开始日期/);
  assert.equal(calls,0);
  await assert.rejects(execute('c3','find_stock',{query:'浦发'}),error=>error===failure);
  assert.equal(calls,1);
});

test('ToolNode discards cancelled results and prevents further execution',async()=>{
  const controller=new AbortController();
  let calls=0;
  const execute=createToolExecutor({},controller.signal,null,{
    compute:async ()=>{calls++;controller.abort();return {discard:true};}
  });
  await assert.rejects(execute('c1','find_stock',{query:'浦发'}),/abort/i);
  await assert.rejects(execute('c2','find_stock',{query:'浦发'}),/abort/i);
  assert.equal(calls,1);
});
