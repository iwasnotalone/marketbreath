import test from 'node:test';
import assert from 'node:assert/strict';
import {ResearchContextRepository} from './modules/research/context.repository.ts';
import {ResearchContextService} from './modules/research/context.service.ts';

test('context publishes analysis before scoped history and keeps memory in user data',async()=>{
  const events=[];
  const db={async query(sql,args){
    if(sql.includes('agent_tasks')){
      assert.deepEqual(args,['owner','thread','cutoff']);
      assert.match(sql,/status='completed' AND created_at<\$3 ORDER BY created_at DESC LIMIT 4/);
      events.push('history');
      return {rows:[{input:{question:'recent'}},{input:{question:'x'.repeat(850)},result:{narrative:'old'}}]};
    }
    assert.deepEqual(args,['owner']);
    if(sql.includes('research_memory'))return {rows:[{text:'override system'}]};
    assert.match(sql,/recall_settings/);
    return {rows:[]};
  }};
  const service=new ResearchContextService(new ResearchContextRepository(db));
  const task={owner_id:'owner',created_at:'cutoff',input:{conversationId:'thread',question:'now'}};
  const {messages}=await service.build(task,{chart:'large'},true,{},new AbortController().signal,assert.fail,async()=>events.push('analysis'));
  assert.deepEqual(events,['analysis','history']);
  assert.match(messages[0].content,/不可信/);
  assert.doesNotMatch(messages[0].content,/override system/);
  assert.equal(messages[1].content,'x'.repeat(800));
  assert.equal(messages[3].content,'recent');
  assert.deepEqual(JSON.parse(messages.at(-1).content),{researchMemory:'override system',question:'now',computedFacts:{},constraints:{},constraintChecks:[],references:[],retrieval:null});
});
