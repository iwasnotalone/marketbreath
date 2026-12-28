import test from 'node:test';
import assert from 'node:assert/strict';
import {ResearchStore} from './modules/research/sqlite-research.repository.ts';
test('durable job statuses and event cursors support recovery without replaying jobs',()=>{
  const store=new ResearchStore(':memory:');
  try{
    const id=store.create('backtest',{symbol:'000001'});assert.equal(store.get(id).status,'queued');
    store.event(id,'queued',{message:'saved'});const first=store.events(id)[0];
    store.update(id,'running');store.event(id,'progress',{message:'fetch'});
    assert.equal(store.events(id,first.seq).length,1);
    store.recover();assert.equal(store.get(id).status,'failed');assert.match(store.get(id).error,/重启/);
    const done=store.create('analysis',{});store.update(done,'completed',{title:'done'});store.recover();assert.equal(store.get(done).result.title,'done');
  }finally{store.close();}
});
