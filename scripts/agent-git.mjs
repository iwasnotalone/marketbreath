import {execFileSync,spawnSync} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';

export const gitCommands=['assign','worktree','handoff','verify','integrate','rework'];
const now=()=>new Date().toISOString();
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trimEnd();
const head=cwd=>git(cwd,'rev-parse','HEAD');
const branch=cwd=>git(cwd,'symbolic-ref','--short','HEAD');
function requireState(task,...allowed){
  if(!allowed.includes(task.status))throw Error('invalid task status '+task.status);
}
function clean(cwd){
  if(git(cwd,'status','--porcelain','--untracked-files=all','--ignore-submodules=none'))
    throw Error('dirty worktree '+cwd);
}

// Never interpret task text as a shell command. Tests still require a trusted checkout.
export function validationCommand(command){
  if(/^npm (test|run (build|test:agents|test:contracts|evals|lint|verify|typecheck))$/.test(command)){
    const args=command.split(' ').slice(1);
    if(process.env.npm_execpath)return [process.execPath,process.env.npm_execpath,...args];
    if(process.platform==='win32')return [process.execPath,path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js'),...args];
    return ['npm',...args];
  }
  if(/^node --test (server|scripts)\/(\*|[\w.-]+)\.test\.mjs$/.test(command))
    return [process.execPath,'--test','--test-reporter=tap',command.split(' ')[2]];
  if(/^python -m unittest discover -s scripts -p test_(\*|[\w]+)\.py$/.test(command))
    return command.split(' ');
  throw Error('unsupported validation command '+command);
}

async function freePort(tasks){
  const used=new Set([...tasks.values()].map(t=>t.workspace?.env.PORT));
  for(let i=0;i<20;i++){
    const port=await new Promise((resolve,reject)=>{
      const server=createServer();
      server.once('error',reject);
      server.listen(0,'0.0.0.0',()=>{
        const value=String(server.address().port);
        server.close(()=>resolve(value));
      });
    });
    if(!used.has(port))return port;
  }
  throw Error('no available port');
}

function snapshot(task){
  const {path:cwd,branch:expected,base}=task.workspace;
  if(branch(cwd)!==expected)throw Error('wrong task branch');
  clean(cwd);
  const commit=head(cwd);
  git(cwd,'merge-base','--is-ancestor',base,commit);
  const range=base+'..'+commit;
  if(git(cwd,'rev-list','--merges',range))throw Error('rebase task branch before handoff');
  const files=git(cwd,'diff','--name-only','--no-renames','-z',base,commit).split('\0').filter(Boolean);
  if(!files.length)throw Error('no committed changes');
  // A fast-forward includes intermediate commits, even changes reverted before handoff.
  const history=git(cwd,'log','--format=','--name-only','--no-renames','-z',range).split('\0');
  for(const file of [...files,...history]){
    if(file&&!task.writeScope.includes(file))throw Error('outside task scope '+file);
  }
  return {head:commit,files};
}

export function execute(task,commit){
  const {path:cwd,env}=task.workspace;
  const testEnv={...process.env,...env};
  for(const name of ['AGENT_RUNTIME','AGENT_REPO','NODE_TEST_CONTEXT'])delete testEnv[name];
  const results=[];
  for(const command of task.validation){
    const [file,...args]=validationCommand(command);
    const start=Date.now();
    console.log(command);
    const direct=!command.startsWith('npm ');
    const run=spawnSync(file,args,{cwd,env:testEnv,stdio:direct?'pipe':'inherit',
      timeout:600000,encoding:'utf8',maxBuffer:16*1024*1024});
    let error=run.error?.message;
    if(direct){
      process.stdout.write(run.stdout||'');
      process.stderr.write(run.stderr||'');
      const ran=command.startsWith('node ')
        ? /^# pass [1-9]\d*\s*$/m.test(run.stdout)
        : Number(run.stderr?.match(/Ran (\d+) tests? in /)?.[1]) >
          Number(run.stderr?.match(/skipped=(\d+)/)?.[1]||0);
      if(!ran&&!error&&run.status===0)error='no passing tests';
    }
    results.push({command,exitCode:run.status,durationMs:Date.now()-start,error});
    if(run.status!==0||error)break;
  }
  const passed=results.length>0&&results.length===task.validation.length&&results.every(r=>r.exitCode===0&&!r.error);
  return {head:commit,at:now(),passed,results};
}

function identity(name){
  if(!name||!/^[\w./:@-]+$/.test(name))throw Error('provide agent identifier');
  return name.toLowerCase();
}
function evidence(args){
  const note=args.join(' ').trim();
  if(!note)throw Error('provide reason or evidence');
  return note;
}
export async function gitCommand(command,task,args,{runtime,root,tasks}){
  if(task.version!==3)throw Error('requires V3 task');
  if(!task.validation.length)throw Error('provide validation commands');
  task.validation.forEach(validationCommand);
  const ws=task.workspace;
  if(command==='assign'){
    requireState(task,'PLANNED','READY');
    if(args.length!==1)throw Error('assign ID AGENT');
    identity(args[0]);
    task.developer=args[0];
    task.attempts++;
    task.status='RUNNING';
    return task.developer;
  }
  if(command==='worktree'){
    requireState(task,'RUNNING');
    if(ws)throw Error('worktree already exists');
    const cwd=path.resolve(runtime,'worktrees',task.id);
    const env={PORT:await freePort(tasks),DATA_DIR:path.resolve(runtime,'data',task.id)};
    await mkdir(env.DATA_DIR,{recursive:true});
    task.workspace={path:cwd,branch:'agents/'+task.id,base:head(root),target:branch(root),env};
    git(root,'worktree','add','-b',task.workspace.branch,cwd,task.workspace.base);
    console.log(JSON.stringify(task.workspace));
    return task.workspace.branch;
  }
  if(!ws)throw Error('create task worktree first');
  if(command==='rework'){
    requireState(task,'REVIEW','VERIFYING','FAILED','RUNNING');
    const reason=evidence(args);
    if(branch(root)!==ws.target)throw Error('wrong target branch');
    ws.base=head(root);
    for(const key of ['report','review','qa','verification','lastError'])delete task[key];
    task.attempts++;
    task.status='RUNNING';
    return reason;
  }
  const current=snapshot(task);
  if(command==='handoff'){
    requireState(task,'RUNNING');
    task.report={...current,at:now(),agent:task.developer,note:evidence(args)};
    task.status='REVIEW';
    return current.head+' '+task.report.note;
  }
  if(current.head!==task.report?.head)throw Error('stale handoff, rework required');
  if(command==='verify'){
    const [role,agent,verdict,...words]=args;
    if(!['reviewer','qa'].includes(role)||!['pass','fail'].includes(verdict))
      throw Error('verify ID reviewer|qa AGENT pass|fail NOTE');
    const review=role==='reviewer';
    requireState(task,review?'REVIEW':'VERIFYING');
    if(!review&&(!task.review||task.qa))throw Error('review required or QA already recorded');
    if([task.developer,task.review?.agent].filter(Boolean).map(identity).includes(identity(agent)))
      throw Error('independent agent required');
    const note=evidence(words);
    task[review?'review':'qa']={agent,verdict,note,head:current.head,at:now()};
    task.status='VERIFYING';
    if(verdict==='fail')task.lastError=role+' rejected '+note;
    else if(!review){
      task.verification=execute(task,current.head);
      if(!task.verification.passed)task.lastError='validation failed';
      else if(snapshot(task).head!==current.head)throw Error('changed during validation');
    }
    if(task.lastError){
      task.status='FAILED';
      console.error(task.lastError);
    }
    return [role,agent,verdict,current.head,note,task.lastError].filter(Boolean).join(' ');
  }
  requireState(task,'VERIFYING');
  const {review,qa,verification}=task;
  if(![review,qa].every(r=>r?.head===current.head&&r.verdict==='pass')||
    new Set([task.developer,review.agent,qa.agent].map(identity)).size!==3||
    !verification?.passed||verification.head!==current.head||
    verification.results.length!==task.validation.length||
    !task.validation.every((c,i)=>verification.results[i].command===c&&verification.results[i].exitCode===0))
    throw Error('independent review and passing QA required');
  clean(root);
  if(branch(root)!==ws.target||head(root)!==ws.base)throw Error('target changed, rework and rebase required');
  git(root,'merge','--ff-only','--no-overwrite-ignore',current.head);
  task.integratedHead=current.head;
  task.status='DONE';
  return current.head;
}
