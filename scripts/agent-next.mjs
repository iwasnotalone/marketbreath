import {execFileSync} from 'node:child_process';
import {readFileSync,lstatSync} from 'node:fs';
import path from 'node:path';

const maxAttempts=3; // Initial assignment plus two automatic retries.
const ACTIVE=['RUNNING','REVIEW','VERIFYING'];
const CHECKPOINT='.runtime/harness/checkpoint.json';

// Read-only git probe: never writes locks and never fails the caller.
function gitQuiet(cwd,...args){
  try{
    return execFileSync('git',['-C',cwd,...args],{encoding:'utf8',
      env:{...process.env,GIT_OPTIONAL_LOCKS:'0'},stdio:['ignore','pipe','pipe'],maxBuffer:1024*1024}).trim();
  }catch{return null;}
}

export function pickup(tasks,owners,agent){
  if(agent){
    for(const task of tasks.values()){
      if(task.version===3&&ACTIVE.includes(task.status)&&
        task.developer?.toLowerCase()===agent.toLowerCase())return {action:'resume',task};
    }
  }
  for(const task of tasks.values()){
    if(task.version!==3||task.blockedReason||!task.validation.length)continue;
    if(task.dependencies.some(id=>tasks.get(id).status!=='DONE'))continue;
    if(task.writeScope.some(file=>owners.has(file.toLowerCase())))continue;
    if(['PLANNED','READY'].includes(task.status))return {action:'assign',task};
    // Rework retains the developer; another identity must not inherit their review rights.
    if(task.status==='FAILED'&&task.workspace?.path&&task.attempts<maxAttempts&&task.developer&&
      (!agent||task.developer.toLowerCase()===agent.toLowerCase()))return {action:'rework',task};
  }
}

// Read-only cross-session handover for one active task. Inspects only the queue's
// expected runtime/worktrees/<id> path and its checkpoint file; never leaks env.
export function handover(task,runtime){
  const ws=task.workspace;
  if(!ws?.path)return `${task.id} action=create-worktree`;
  const expected=path.resolve(runtime,'worktrees',task.id);
  if(path.resolve(ws.path)!==expected)return `${task.id} worktree=${expected} path-mismatch`;
  let checkpoint='missing',cpHead=null;
  try{
    for(const p of [path.resolve(runtime,'worktrees'),expected]){
      if(!lstatSync(p,{throwIfNoEntry:false})?.isDirectory())return `${task.id} action=inspect-worktree`;
    }
    for(const p of ['.runtime','.runtime/harness'])if(!lstatSync(path.join(expected,p)).isDirectory())throw Error('invalid directory');
    const file=path.join(expected,CHECKPOINT);
    const stat=lstatSync(file);
    if(!stat.isFile()||stat.size>1024*1024)throw Error('invalid checkpoint');
    const cp=JSON.parse(readFileSync(file,'utf8'));
    checkpoint=['active','checking','passed','finished','failed'].includes(cp?.status)?cp.status:'unknown';
    cpHead=typeof cp?.head==='string'&&/^[a-f0-9]{40,64}$/.test(cp.head)?cp.head:null;
  }catch(error){
    if(error.code!=='ENOENT')checkpoint='invalid';
  }
  const branch=gitQuiet(expected,'symbolic-ref','--short','HEAD');
  const head=gitQuiet(expected,'rev-parse','HEAD');
  const drift=[];
  if(branch===null)drift.push('branch=no-worktree');
  else if(branch!==ws.branch)drift.push(`branch=${branch}!=${ws.branch}`);
  if(head!==null&&cpHead&&head!==cpHead)drift.push(`head=${head.slice(0,7)}!=${cpHead.slice(0,7)}`);
  const action=drift.length?'inspect-drift':task.status==='REVIEW'?'independent-review':task.status==='VERIFYING'?
    (task.verification?.passed?'integrate':'independent-qa'):
    ({missing:'start',invalid:'inspect-checkpoint',unknown:'inspect-checkpoint',finished:'audit',failed:'fix',checking:'inspect-lock'})[checkpoint]||'resume';
  return `${task.id} action=${action} checkpoint=${checkpoint} ${drift.length?drift.join(' '):'drift=none'} worktree=${expected}`;
}

export function summary(tasks,owners,agent,runtime){
  const choice=pickup(tasks,owners,agent);
  const counts={};
  const active=[];
  const handoff=[];
  for(const task of tasks.values()){
    if(task.status==='DONE')continue;
    counts[task.status]=(counts[task.status]||0)+1;
    if(active.length<4&&ACTIVE.includes(task.status)){
      active.push(`${task.id} ${task.status} ${task.developer||'-'}`.slice(0,100));
    }
  }
  if(runtime){
    for(const task of tasks.values()){
      if(!ACTIVE.includes(task.status))continue;
      const line=handover(task,runtime);
      if(line)handoff.push(line.slice(0,240));
      if(handoff.length>=4)break;
    }
  }
  const next=choice?`${choice.action} ${choice.task.id} ${choice.task.developer||choice.task.role} ${choice.task.title.slice(0,80)}`:'none';
  return [`next: ${next}`,JSON.stringify(counts),...active,...handoff].join(' | ');
}
