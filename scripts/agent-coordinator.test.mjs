import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const exec=promisify(execFile);
async function queue(t){
  const runtime=await mkdtemp(path.join(tmpdir(),'agent-test-'));
  t.after(()=>rm(runtime,{recursive:true,force:true}));
  await mkdir(path.join(runtime,'tasks'));
  const run=async (...args)=>(await exec(process.execPath,['scripts/agent-coordinator.mjs',...args],
    {env:{...process.env,AGENT_RUNTIME:runtime}})).stdout;
  const template=JSON.parse(await readFile('.agents/templates/task.json','utf8'));
  const add=(id,fields={})=>writeFile(path.join(runtime,'tasks',id+'.json'),JSON.stringify({
    ...template,id,role:'frontend',title:'Chart',objective:'Display totals',
    acceptance:['Totals visible'],writeScope:['src/components/Chart.tsx'],...fields
  }));
  return {run,add,runtime};
}
const a='TASK-001',b='TASK-002';
test('dependency requires verified handoff across separate sessions',async t=>{
  const {run,add}=await queue(t);
  assert.match(await run('validate'),/validated 0/);
  await add(a);
  await add(b,{dependencies:[a],role:'reviewer',writeScope:[]});
  assert.doesNotMatch(await run('ready'),/TASK-002/);
  await assert.rejects(run('transition',b,'RUNNING'),/pending dependencies/);
  await assert.rejects(run('transition',a,'DONE','skip'),/invalid transition/);
  await run('transition',a,'RUNNING');
  await assert.rejects(run('transition',a,'REVIEW'),/evidence/);
  for(const state of ['REVIEW','VERIFYING','DONE'])await run('transition',a,state,'report');
  assert.match(await run('ready'),/TASK-002/);
  assert.match(await run('brief',b),/Reviewer Agent[\s\S]*Task Handoff/);
});

test('retry preserves reasons in event history',async t=>{
  const {run,add,runtime}=await queue(t);
  await add(a);
  for(const state of ['BLOCKED','FAILED']){
    await run('transition',a,'RUNNING');
    await run('transition',a,state,'timeout');
    assert.match(await run('status'),/timeout/);
    await run('transition',a,'READY');
    assert.match(await run('ready'),/TASK-001/);
  }
  const events=(await readFile(path.join(runtime,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.length,6);
  assert.equal(events[4].attempt,2);
  assert.equal(events[4].note,'timeout');
});

test('reject invalid scope, role and dependency graph',async t=>{
  const {run,add}=await queue(t);
  for(const fields of [{role:'reviewer'},{role:'constructor'},{writeScope:['src/pages/../secret']},
    {writeScope:['src/pages/**']},{dependencies:[b]}]){
    await add(a,fields);
    await assert.rejects(run('ready'),/scope|role|missing dependency/);
  }
  await add(b,{dependencies:[a]});
  await assert.rejects(run('validate'),/cycle/);
});

test('only one writer can claim a file',async t=>{
  const {run,add}=await queue(t);
  await add(a);
  await add(b,{writeScope:['src/components/chart.tsx']});
  assert.doesNotMatch(await run('ready'),/TASK-002/);
  const results=await Promise.allSettled([a,b].map(id=>run('transition',id,'RUNNING')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(await run('ready'),'');
  await assert.rejects(run('transition',[a,b][results.findIndex(r=>r.status==='rejected')],'RUNNING'),/reserved/);
});
