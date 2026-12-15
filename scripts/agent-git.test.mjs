import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {validationCommand,execute} from './agent-git.mjs';

test('empty test discovery cannot count as evidence',t=>{
  const cwd=mkdtempSync(path.join(tmpdir(),'empty-tests-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  mkdirSync(path.join(cwd,'scripts'));
  for(const command of ['node --test scripts/*.test.mjs','python -m unittest discover -s scripts -p test_typo.py']){
    const result=execute({workspace:{path:cwd,env:{}},validation:[command]},'test');
    assert.equal(result.passed,false);
  }
});

test('reject arbitrary command strings',()=>{
  for(const c of ['npm run shell','node --test server/a.test.mjs && echo x','python -c pass'])
    assert.throws(()=>validationCommand(c),/unsupported/);
});

test('real worktree isolation, independent review, failed validation, rework and integration',t=>{
  const base=mkdtempSync(path.join(tmpdir(),'agent git '));
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(base,'repo'),runtime=path.join(base,'queue');
  mkdirSync(path.join(runtime,'tasks'),{recursive:true});
  mkdirSync(path.join(root,'server'),{recursive:true});
  const options={encoding:'utf8',stdio:'pipe'};
  const git=(cwd,...args)=>execFileSync('git',args,{...options,cwd}).trim();
  git(root,'init','-b','main');
  git(root,'config','user.name','Test');
  git(root,'config','user.email','test@example.invalid');
  const commit=cwd=>{
    git(cwd,'add','.');
    git(cwd,'commit','-m','test');
  };
  const file='server/check.test.mjs',id='TASK-001',other='TASK-002';
  writeFileSync(path.join(root,file),'// baseline\n');
  commit(root);
  const run=(command,...args)=>execFileSync(process.execPath,['scripts/agent-coordinator.mjs',command,...args],
    {...options,env:{...process.env,AGENT_RUNTIME:runtime,AGENT_REPO:root}});
  const taskFile=key=>path.join(runtime,'tasks',key+'.json');
  const state=(key=id)=>JSON.parse(readFileSync(taskFile(key),'utf8'));
  for(const key of [id,other]){
    writeFileSync(taskFile(key),JSON.stringify({version:3,id:key,role:'backend',title:'test',objective:'test',
      status:'PLANNED',dependencies:[],acceptance:['works'],readScope:[],writeScope:[key===id?file:'server/b.mjs'],
      validation:['node --test '+file]}));
    assert.throws(()=>run('transition',key,'RUNNING'),/dedicated/);
    run('assign',key,'dev');
    run('worktree',key);
  }
  const {path:cwd,env}=state().workspace;
  for(const k of ['DATA_DIR','PORT'])assert.notEqual(env[k],state(other).workspace.env[k]);
  const edit=code=>writeFileSync(path.join(cwd,file),code+'\n');
  const handoff=()=>run('handoff',id,'ready');
  const review=()=>run('verify',id,'reviewer','r','pass','checked');
  const qa=()=>run('verify',id,'qa','q','pass','simulated');
  edit('throw Error("broken")');
  assert.throws(handoff,/dirty/);
  commit(cwd);
  handoff();
  assert.throws(()=>run('verify',id,'reviewer','Dev','pass','self'),/independent/);
  review();
  assert.throws(()=>run('verify',id,'qa','r','pass','self'),/independent/);
  assert.throws(qa,/validation failed/);
  assert.equal(state().verification.passed,false);
  run('rework',id,'fix');
  for(const key of ['report','review','qa','verification'])assert.equal(state()[key],undefined);
  edit('if(!process.env.DATA_DIR || !Number(process.env.PORT)) throw Error("env")');
  commit(cwd);
  handoff();
  review();
  assert.throws(()=>run('integrate',id),/QA required/);
  qa();
  assert.equal(state().verification.passed,true);
  edit('// new change');
  commit(cwd);
  assert.throws(()=>run('integrate',id),/stale/);
  run('rework',id,'new commit');
  handoff();
  review();
  qa();
  run('integrate',id);
  assert.equal(state().status,'DONE');
  assert.equal(git(root,'rev-parse','HEAD'),state().integratedHead);
  const second=state(other).workspace.path;
  writeFileSync(path.join(second,'other'),'outside');
  commit(second);
  assert.throws(()=>run('handoff',other,'ready'),/outside task scope/);
});
