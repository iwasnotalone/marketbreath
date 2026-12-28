import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {compileStrategy} from './modules/strategy/ai-strategy-compiler.ts';

const spec={
  name:'private strategy',symbol:'000001',assetType:'stock',
  entry:{match:'all',conditions:[{left:{kind:'field',name:'close'},op:'cross_above',right:{kind:'sma',period:20},multiplier:1}]},
  exit:{match:'any',conditions:[]},positionPct:30,stopLossPct:5,takeProfitPct:null,maxHoldingBars:10,
  timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'private rationale',
  assumptions:['private note'],unresolved:[],
};
const body={spec,description:'original',modelProvider:'deepseek'};

test('explicit saves append immutable versions; foreign parents are invisible', async t=>{
  const {createVersionRepository}=await import('./modules/strategy/version.repository.ts');
  const {createVersionService}=await import('./modules/strategy/version.service.ts');
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  const service=createVersionService(await createVersionRepository({sqlite}));
  await assert.rejects(service.create({...body,code:'untrusted'},'a'));
  assert.deepEqual(await service.list('a'),[]);
  const first=await service.create(body,'a');
  assert.equal(first.codeHash,compileStrategy(spec).codeHash);
  assert.equal(first.parentId,null);
  const child={...body,parentId:first.id,description:'changed'};
  assert.equal(await service.get(first.id,'b'),null);
  assert.equal(await service.create(child,'b'),null);
  assert.deepEqual(await service.list('b'),[]);
  const second=await service.create(child,'a');
  assert.notEqual(second.id,first.id);
  assert.equal(second.parentId,first.id);
  assert.deepEqual(await service.get(first.id,'a'),first);
  assert.equal((await service.list('a')).length,2);
});
