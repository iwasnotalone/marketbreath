import {mkdir,readFile,readdir,writeFile,appendFile,rename,rmdir} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {gitCommand,gitCommands} from './agent-git.mjs';

import {pickup,summary} from './agent-next.mjs';

const root=path.resolve(import.meta.dirname,'..');
const runtime=process.env.AGENT_RUNTIME || path.join(root,'.runtime','agents');
const dir=path.join(runtime,'tasks');
const read=file=>readFile(file,'utf8');
const json=async file=>JSON.parse((await read(file)).replace(/^\uFEFF/,''));
const active=['RUNNING','REVIEW','VERIFYING'];
const transitions={
  PLANNED:['READY','RUNNING','BLOCKED'],
  READY:['RUNNING','BLOCKED'],
  RUNNING:['REVIEW','FAILED','BLOCKED'],
  REVIEW:['VERIFYING','FAILED','BLOCKED'],
  VERIFYING:['DONE','FAILED','BLOCKED'],
  FAILED:['READY'], BLOCKED:['READY'], DONE:[]
};
const label=z.string().trim().min(1);
const idSchema=z.string().regex(/^TASK-\d+$/);
const schema=z.object({
  id:idSchema,title:label,objective:label,role:label,status:z.enum(Object.keys(transitions)),
  dependencies:z.array(idSchema),acceptance:z.array(label).min(1),
  readScope:z.array(label),writeScope:z.array(label),validation:z.array(label),
  attempts:z.number().int().nonnegative().default(0)
}).passthrough();

function checkQueue(tasks,roles){
  const seen=new Set(),visiting=new Set(),owners=new Map();
  function visit(id){
    if(seen.has(id))return;
    if(visiting.has(id))throw Error('dependency cycle at '+id);
    const task=tasks.get(id);
    if(!task)throw Error('missing dependency '+id);
    visiting.add(id);
    task.dependencies.forEach(visit);
    visiting.delete(id);
    seen.add(id);
  }
  for(const [id,t] of tasks){
    visit(id);
    if(!Object.hasOwn(roles,t.role))throw Error(id+' unknown role '+t.role);
    const paths=new Set();
    for(const file of t.writeScope){
      if(paths.has(file.toLowerCase()))throw Error(id+' duplicate path '+file);
      paths.add(file.toLowerCase());
      if(file.split('/').some(part=>!part || /[. ]$/.test(part)) ||
        /[\\:*?"<>|[\]{}\x00-\x1f]/.test(file) ||
        !roles[t.role].writeScope.some(pattern=>path.matchesGlob(file,pattern)))
        throw Error(id+' outside role scope or invalid file '+file);
      if(active.includes(t.status)){
        const key=file.toLowerCase();
        if(owners.has(key))throw Error(file+' reserved by '+owners.get(key));
        owners.set(key,id);
      }
    }
    if(!['PLANNED','BLOCKED','FAILED'].includes(t.status) &&
       t.dependencies.some(dep=>tasks.get(dep).status!=='DONE'))throw Error(id+' pending dependencies');
  }
  return owners;
}

async function run(command,id,next,...words){
  const {roles}=await json(path.join(root,'.agents','roles.json'));
  const tasks=new Map();
  const names=await readdir(dir).catch(error=>{
    if(command==='next'&&error.code==='ENOENT')return [];
    throw error;
  });
  for(const name of names.sort()){
    if(!name.endsWith('.json'))continue;
    const task=schema.parse(await json(path.join(dir,name)));
    if(name!==task.id+'.json')throw Error('filename mismatch '+name);
    tasks.set(task.id,task);
  }
  const owners=checkQueue(tasks,roles);
  if(command==='next')return console.log(summary(tasks,owners,null,runtime));
  const context={runtime,tasks,root:process.env.AGENT_REPO||root};
  async function changelog(version){
    const {record}=await import('./agent-changelog.mjs');
    console.log(record(context.root,tasks,version)?'CHANGELOG.md updated; review and commit separately':'changelog: pending or already recorded');
  }
  if(command==='changelog')return changelog(id);
  if(command==='advance'){
    if(!id||next!==undefined||!/^[\w./:@-]+$/.test(id))throw Error('advance AGENT_ID');
    const choice=pickup(tasks,owners,id);
    if(!choice)return console.log(summary(tasks,owners,id,runtime));
    const {action,task}=choice;
    if(action==='resume')return console.log(`resume ${task.id} ${task.status} ${task.workspace?.path||''}`);
    const from=task.status;
    const args=action==='assign'?[id]:[task.lastError||'retry failed validation'];
    const note=await gitCommand(action,task,args,context);
    return save(task,from,note,action);
  }
  if(command==='plan'){
    const {plan}=await import('./agent-plan.mjs');
    return plan(id,{dir,tasks,schema,roles,checkQueue});
  }
  if(['dashboard','report','rate'].includes(command)){
    const {boardCommand}=await import('./agent-board.mjs');
    return boardCommand(command,process.argv.slice(3),{runtime,tasks:[...tasks.values()]});
  }
  if(command==='validate')return console.log('validated '+tasks.size+' task(s)');
  if(command==='status'||command==='ready'){
    for(const t of tasks.values()){
      const waiting=t.dependencies.filter(dep=>tasks.get(dep).status!=='DONE');
      const busy=t.writeScope.map(f=>owners.get(f.toLowerCase())).filter(owner=>owner&&owner!==t.id);
      if(command==='ready'){
        if(!['PLANNED','READY'].includes(t.status)||waiting.length||busy.length)continue;
        t.writeScope.forEach(f=>owners.set(f.toLowerCase(),t.id));
      }
      console.log([t.id,t.status,t.role,t.title,...waiting,...busy,t.blockedReason,t.lastError].filter(Boolean).join('\t'));
    }
    return;
  }
  if(!['transition','brief',...gitCommands].includes(command))throw Error('Use next | advance AGENT_ID | validate | status | ready | brief | transition | plan | dashboard | report | rate | '+gitCommands.join(' | '));
  const task=tasks.get(id);
  if(!task)throw Error('unknown task '+id);
  if(command==='brief'){
    console.log(await read(path.join(root,'.agents','roles',task.role+'.md')));
    console.log(JSON.stringify({task,role:roles[task.role]},null,2));
    console.log('Only edit task.writeScope. Return this handoff:');
    console.log(await read(path.join(root,'.agents','templates','handoff.md')));
    return;
  }
  const from=task.status;
  if(gitCommands.includes(command)){
    const note=await gitCommand(command,task,process.argv.slice(4),context);
    await save(task,from,note,command);
    const version=task.spec?.name?.match(/^DEV-\d+(?=\s|$)/)?.[0];
    if(command==='integrate'&&version){
      try{await changelog(version);}catch(error){
        console.error(`Integration saved; retry changelog ${version}: ${error.message}`);
        process.exitCode=1;
      }
    }
    if(command==='integrate')console.log(summary(tasks,checkQueue(tasks,roles),null,runtime));
    if(task.status==='FAILED')process.exitCode=1;
    return;
  }
  if(task.version===3)throw Error('V3 tasks require dedicated commands');
  const note=words.join(' ').trim();
  if(!transitions[from].includes(next))throw Error('invalid transition '+from+' -> '+next);
  if(['BLOCKED','FAILED','REVIEW','VERIFYING','DONE'].includes(next)&&!note)throw Error('provide reason or evidence');
  task.status=next;
  task.blockedReason=next==='BLOCKED'?note:null;
  task.lastError=next==='FAILED'?note:null;
  if(next==='RUNNING')task.attempts++;
  await save(task,from,note,'status_changed');

  async function save(task,from,note,type){
    const {id,status:next}=task;
    task.updatedAt=new Date().toISOString();
    task.createdAt ||= task.updatedAt;
    checkQueue(tasks,roles);
    const file=path.join(dir,id+'.json');
    await writeFile(file+'.tmp',JSON.stringify(task,null,2)+'\n');
    await rename(file+'.tmp',file);
    await appendFile(path.join(runtime,'events.jsonl'),JSON.stringify({
      at:task.updatedAt,type,id,from,status:next,attempt:task.attempts,note,
      verification:type==='verify'?task.verification:undefined
    })+'\n');
    console.log(id+' -> '+next);
  }
}

async function main(){
  const args=process.argv.slice(2);
  if(args[0]==='next')return run(...args);
  await mkdir(dir,{recursive:true});
  if(!['changelog','advance','transition','plan','rate',...gitCommands].includes(args[0]))return run(...args);
  const lock=path.join(runtime,'transition.lock');
  await mkdir(lock);
  try{await run(...args);}finally{await rmdir(lock);}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});