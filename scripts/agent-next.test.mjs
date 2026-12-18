import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

function fixture(t){
  const base=mkdtempSync(path.join(tmpdir(),'pickup-'));
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const runtime=path.join(base,'queue'),root=path.join(base,'repo');
  const file=i=>path.join(runtime,'tasks',`TASK-${i}.json`);
  const state=i=>JSON.parse(readFileSync(file(i),'utf8'));
  const put=(i,extra={})=>{
    mkdirSync(path.dirname(file(i)),{recursive:true});
    writeFileSync(file(i),JSON.stringify({version:3,id:`TASK-${i}`,role:'backend',title:'example',objective:'test',
      status:'PLANNED',dependencies:[],acceptance:['works'],readScope:[],writeScope:[`server/${i}.mjs`],
      validation:['node --test server/check.test.mjs'],...extra}));
  };
  const run=(...args)=>execFileSync(process.execPath,[path.join(import.meta.dirname,'agent-coordinator.mjs'),...args],
    {encoding:'utf8',stdio:'pipe',env:{...process.env,AGENT_RUNTIME:runtime,AGENT_REPO:root}});
  return {runtime,root,put,state,run};
}

test('next is read only even before initialization and skips blocked, waiting, legacy and reserved tasks',t=>{
  const {runtime,put,state,run}=fixture(t);
  assert.match(run('next'),/next: none/);
  assert.equal(existsSync(runtime),false);
  put(1,{status:'BLOCKED'});
  put(2,{dependencies:['TASK-1']});
  put(3,{version:2});
  put(4,{status:'REVIEW',developer:'other',writeScope:['server/A.mjs']});
  put(5,{writeScope:['server/a.mjs']});
  put(6);
  assert.match(run('next'),/next: assign TASK-6/);
  assert.equal(state(6).status,'PLANNED');
  assert.equal(existsSync(path.join(runtime,'events.jsonl')),false);
});

test('advance locks selection and resumes own work without crossing review gates',t=>{
  const {runtime,put,state,run}=fixture(t);
  put(1);put(2);
  const lock=path.join(runtime,'transition.lock');
  mkdirSync(lock);
  assert.throws(()=>run('advance','dev'),/EEXIST/);
  rmSync(lock,{recursive:true});
  assert.match(run('advance','dev'),/TASK-1 -> RUNNING/);
  assert.equal(state(1).developer,'dev');
  assert.match(run('next'),/TASK-1 RUNNING dev/);
  assert.match(run('advance','DEV'),/resume TASK-1/);
  assert.equal(state(1).attempts,1);
  for(const status of ['REVIEW','VERIFYING']){
    put(1,{status,developer:'dev'});
    assert.match(run('advance','dev'),/resume TASK-1/);
    assert.equal(state(1).status,status);
  }
  assert.equal(state(2).status,'PLANNED');
  assert.equal(readFileSync(path.join(runtime,'events.jsonl'),'utf8').trim().split('\n').length,1);
});

test('failed rework is bounded, resets evidence and integration only previews newly ready work',t=>{
  const {root,put,state,run}=fixture(t);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'});
  mkdirSync(path.join(root,'server'),{recursive:true});
  git(root,'init','-b','main');
  git(root,'config','user.name','Test');
  git(root,'config','user.email','test@example.invalid');
  const commit=(cwd,text)=>{
    writeFileSync(path.join(cwd,'server/check.test.mjs'),text);
    git(cwd,'add','server/check.test.mjs');
    git(cwd,'commit','-m','test');
  };
  commit(root,'// baseline');
  put(1,{writeScope:['server/check.test.mjs']});
  put(2,{dependencies:['TASK-1']});
  run('advance','dev');
  run('worktree','TASK-1');
  commit(state(1).workspace.path,'import test from "node:test"; test("ok",()=>{});');
  run('handoff','TASK-1','ready');
  assert.throws(()=>run('verify','TASK-1','reviewer','rev','fail','fix'),/rejected/);
  const failed=state(1);
  assert.match(run('advance','other'),/next: none/);
  put(1,{...failed,attempts:3});
  assert.match(run('advance','dev'),/next: none/);
  put(1,{...failed,attempts:2});
  assert.match(run('advance','dev'),/TASK-1 -> RUNNING/);
  assert.equal(state(1).attempts,3);
  assert.equal(state(1).review,undefined);
  assert.equal(state(1).report,undefined);
  run('handoff','TASK-1','fixed');
  run('verify','TASK-1','reviewer','rev','pass','checked');
  run('verify','TASK-1','qa','tester','pass','checked');
  assert.match(run('integrate','TASK-1'),/next: assign TASK-2/);
  assert.equal(state(2).status,'PLANNED');
});

test('handover is read only and reports worktree, checkpoint and branch/head drift without leaking env',t=>{
  const {root,put,state,run}=fixture(t);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'});
  mkdirSync(path.join(root,'server'),{recursive:true});
  git(root,'init','-b','main');
  git(root,'config','user.name','Test');
  git(root,'config','user.email','test@example.invalid');
  writeFileSync(path.join(root,'server/check.test.mjs'),'// baseline');
  git(root,'add','.');git(root,'commit','-m','baseline');
  put(1,{writeScope:['server/check.test.mjs']});
  run('advance','dev');
  run('worktree','TASK-1');
  const ws=state(1).workspace;
  assert.ok(ws.path);
  const ckpt=path.join(ws.path,'.runtime','harness','checkpoint.json');
  const writeCkpt=obj=>{mkdirSync(path.dirname(ckpt),{recursive:true});writeFileSync(ckpt,JSON.stringify(obj));};
  // Missing checkpoint reported without creating anything.
  assert.match(run('next'),/checkpoint=missing/);
  assert.equal(existsSync(ckpt),false);
  // Valid checkpoint with current head: no drift.
  const head=git(ws.path,'rev-parse','HEAD').trim();
  writeCkpt({status:'active',head});
  const ok=run('next');
  assert.match(ok,/checkpoint=active/);
  assert.match(ok,/action=resume/);
  writeCkpt({status:'private-value',head:'private-value'});
  assert.doesNotMatch(run('next'),/private-value/);
  assert.match(ok,/drift=none/);
  // Malformed checkpoint.
  writeFileSync(ckpt,'{broken');
  assert.match(run('next'),/checkpoint=invalid/);
  // Branch drift.
  writeCkpt({status:'active',head});
  git(ws.path,'checkout','-b','drifted');
  assert.match(run('next'),/branch=drifted/);
  const saved=state(1);
  for(const status of ['REVIEW','VERIFYING']){
    put(1,{...saved,status,verification:{passed:true}});
    assert.match(run('next'),/action=inspect-drift/);
  }
  put(1,saved);
  git(ws.path,'checkout','agents/TASK-1');
  // Head drift after a new commit on the task branch.
  writeFileSync(path.join(ws.path,'server/check.test.mjs'),'import test from "node:test"; test("ok",()=>{});');
  git(ws.path,'add','.');git(ws.path,'commit','-m','drift');
  assert.match(run('next'),/head=/);
  // No secrets leak; next remains read only.
  const out=run('next');
  assert.doesNotMatch(out,/PORT/);
  assert.doesNotMatch(out,/DATA_DIR/);
  assert.equal(state(1).status,'RUNNING');
  assert.equal(readFileSync(ckpt,'utf8'),JSON.stringify({status:'active',head}));
});
